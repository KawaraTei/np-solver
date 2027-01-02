using System.IO.Compression;
using System.Text.Json;
using NpSolver;

internal static partial class Batch
{
    private sealed record Frozen(string Key, Squeeze.FrozenCalls Calls);
    private sealed record Comparison(string Prices, string[] Profiles);
    private sealed record BucketControl(string Menu, Dictionary<string, double[][]> Ranges);
    private sealed record Experiment(string Source, string[] Hands,
        Dictionary<string,double[][]> Models, Comparison[] Tests,
        Dictionary<string,double[][]>? Centers = null,
        Dictionary<string,double[][]>? ThreeBets = null,
        Dictionary<string,double[][]>? ThreeCenters = null,
        Dictionary<string,Squeeze.SrpStudy.BbLock>? BbLocks = null,
        BucketControl? ThreeBuckets = null, bool DoubleIterations = false);

    // A local experiment. Never replace the library's opening range or use
    // an experimental price as an input to the ordinary postflop collection.
    public static void Feedback(Settings settings, string bookFile, string library, string cache,
        string folder, string? plan, Action<string> log, CancellationToken cancel)
    {
        var book = JsonSerializer.Deserialize<Book>(File.ReadAllBytes(bookFile), Json)!;
        int stack = book.Stack;
        var cfg = settings.ForStack(stack);
        var tri = cfg.ThreeWay!;
        var data = Path.Combine(library, "data");
        var index = JsonSerializer.Deserialize<IndexFile>(File.ReadAllBytes(Path.Combine(data, "index.json")), Json)!;
        var (start, source) = StartBoard(book, index, data);
        var actual = index.Entries.Single(e => e.Digest == source);
        var published = JsonSerializer.Deserialize<Solution>(File.ReadAllBytes(Path.Combine(data, actual.File)), Json)!;
        if (cfg.Rake != index.Rake || cfg.Cap != index.Cap || stack != 100)
            throw new ArgumentException("Use the same NL50 100bb game as the published ranges.");
        double[][] HandRanges(BoardPass pass) => pass.Ranges.Select(range => Cards.All.GroupBy(h => h.Id).OrderBy(g => g.Key)
            .Select(g => range[BoardCards.ComboId(g.First())])
            .Select(p => p >= book.Cutoff * range.Max() ? p : 0).ToArray()).ToArray();
        var ranges = HandRanges(start);
        string openId = book.Opening, response = openId + "-o", bbId = response + "-f";
        var experiment = plan == null ? new Experiment(source, Cards.Names, [], []) :
            JsonSerializer.Deserialize<Experiment>(File.ReadAllBytes(plan), Json)!;
        if (experiment.Source != source || !experiment.Hands.SequenceEqual(Cards.Names)
            || experiment.Models.ContainsKey("base")) throw new InvalidDataException("Check model source and hand order.");
        double[][]? raised = null;
        if (experiment.ThreeBets != null)
        {
            if (experiment.ThreeBets.ContainsKey("base")) throw new InvalidDataException("Reserved base model.");
            raised = HandRanges(StartBoard(book with { PotKind = FlopPot.ThreeBet }, index, data, experiment: true).Item1);
        }
        if (experiment.ThreeCenters != null && (experiment.ThreeBets == null ||
            experiment.ThreeCenters.Keys.Any(k => !experiment.ThreeBets.ContainsKey(k))))
            throw new InvalidDataException("A changed 3-bet range needs a matching continuation value.");
        // A locked strategy trains at its free counterpart's prices, even
        // when the comparison uses the unmodified published model.
        var lockPrices = new Dictionary<string,string>();
        foreach (var name in experiment.BbLocks?.Keys.AsEnumerable() ?? [])
        {
            var matches = experiment.Tests.Where(t => t.Profiles.Contains(name)).ToArray();
            if (name == "base" || matches.Length != 1 || !matches[0].Profiles.Contains(matches[0].Prices)
                || experiment.BbLocks!.ContainsKey(matches[0].Prices) || experiment.Models.ContainsKey(name)
                || experiment.Centers?.ContainsKey(name) == true || experiment.ThreeBets?.ContainsKey(name) == true)
                throw new InvalidDataException("A BB lock needs one free, shared price model.");
            lockPrices.Add(name, matches[0].Prices);
        }
        string PriceKey(string name) => lockPrices.GetValueOrDefault(name, name);
        double[][] RaiseCenter(string name) => experiment.ThreeCenters?.GetValueOrDefault(PriceKey(name)) ?? raised!;
        Directory.CreateDirectory(folder);
        var eq = new Equity();
        var projection = LoadProjection(cfg, cache, eq, log, cancel);
        Squeeze NewGame() => new(projection, new(stack, cfg.Rake, cfg.Cap), cfg.SizesFor(Seat.BTN,stack),
            Seat.BTN, Seat.SB, null, tri.Multiplier(stack, true));
        var key = Hash(JsonSerializer.SerializeToUtf8Bytes(new { version = 1, cfg, source }, Json));
        var file = Path.Combine(folder, key + ".prices.json.gz");
        Squeeze.FrozenCalls frozen;
        Result? initial = null;
        if (File.Exists(file))
        {
            using var input = File.OpenRead(file);
            using var gz = new GZipStream(input, CompressionMode.Decompress);
            var item = JsonSerializer.Deserialize<Frozen>(gz, Json)!;
            frozen = item.Key == key ? item.Calls : throw new InvalidDataException("Price cache identity mismatch.");
        }
        else
        {
            using var runouts = LoadRunouts(cfg, cache, eq, log, cancel);
            var boards = new ThreeBoards(cfg.Chance.Flops, cfg.Workers, log, cancel);
            var checkpoint = new RoundCheckpoint(file + ".partial", key, log);
            Squeeze.FrozenCalls? capture = null;
            initial = SqueezeEngine.Solve(NewGame(), runouts, boards, tri.Accuracy, Math.Min(cfg.Workers, 2),
                (p,r) => log($"Preflop {p.Round}/{tri.Accuracy.Rounds}, BTN {r.OpenRate:P2}"), cancel,
                checkpoint, final => capture = final.FreezeCalls());
            frozen = capture!;
            Check(initial);
            SaveGzip(file, new Frozen(key, frozen));
            checkpoint.Complete();
        }

        void Check(Result result)
        {
            var replay = Solution.Pack("", stack, result, []);
            // Confirm the model actually reproduces all published decisions
            // (including other branches) before attributing a change to SRP.
            var a = JsonSerializer.SerializeToUtf8Bytes(replay.Nodes, Json);
            var b = JsonSerializer.SerializeToUtf8Bytes(published.Nodes, Json);
            if (!a.SequenceEqual(b)) throw new InvalidDataException("Replay differs from published preflop game.");
        }

        Squeeze.SrpStudy Tree(string name)
        {
            name = PriceKey(name);
            // A second pass prices the same leaf against the ranges reached
            // AFTER the first update. The original tree and all other calls
            // still use the unchanged, verified snapshot.
            var center = experiment.Centers?.GetValueOrDefault(name) ?? ranges;
            var game = new Squeeze.SrpStudy(NewGame(), frozen, center);
            if (name != "base")
            {
                bool srp = experiment.Models.TryGetValue(name, out var target);
                if (srp) game.Calibrate(target!);
                if (experiment.ThreeBets != null && experiment.ThreeBets.TryGetValue(name, out var three))
                    game.ThreeBet(RaiseCenter(name)).Calibrate(three);
                else if (!srp) throw new InvalidDataException("Unknown price model " + name);
            }
            return game;
        }
        var baseline = Tree("base");
        var reference = baseline.Reference();
        if (plan == null)
        {
            var (first, later, _) = ComparisonMenus(book, true);
            using var runouts = LoadRunouts(cfg, cache, eq, log, cancel);
            var buckets = baseline.BucketPrice(runouts, tri.Accuracy.HeadsUp, first, later);
            Write(Path.Combine(folder, "buckets.json"), JsonSerializer.SerializeToUtf8Bytes(new {
                source, hands = Cards.Names, first, later, steps = tri.Accuracy.HeadsUp, buckets
            }, Json));
            log($"Matched bucket gain {buckets.Gain:F6}bb");
        }
        var control = initial ?? baseline.Solve(tri.Accuracy.Preflop, cancel);
        Check(control);
        var sanity = Tree("base").Score(control, control, control);
        if (Math.Abs(sanity.Gain.Sum() - control.Gain) > 1e-9)
            throw new InvalidOperationException("Profile replay has different best-response gains.");
        log($"Replayed {published.Nodes.Length} decisions. Base gain {control.Gain:F8}bb");
        if (experiment.ThreeBuckets is { } request)
        {
            // Fix both ranges and the postflop card distribution while
            // changing the bet menu, then compare to ordered-card results.
            var (one, three, later) = RaisedMenus(book with { PotKind = FlopPot.ThreeBet });
            var first = request.Menu switch {
                "one" => one, "three" => three, _ => throw new InvalidDataException("Check the flop menu.")
            };
            using var runouts = LoadRunouts(cfg, cache, eq, log, cancel);
            int steps = tri.Accuracy.HeadsUp;
            var observations = request.Ranges.ToDictionary(pair => pair.Key, pair => {
                var view = Tree("base").ThreeBet(pair.Value);
                var reference = view.Reference();
                var standard = view.BucketPrice(runouts, steps);
                var matched = view.BucketPrice(runouts, steps, first, later);
                log($"{pair.Key} abstract gains {standard.Gain:F6}/{matched.Gain:F6}bb");
                return new { reference, standard, matched };
            });
            Write(Path.Combine(folder, "three-buckets.json"), JsonSerializer.SerializeToUtf8Bytes(new {
                source, hands = Cards.Names, request.Menu, steps, first, later, observations
            }, Json));
        }
        Write(Path.Combine(folder,"reference.json"), JsonSerializer.SerializeToUtf8Bytes(new {
            source, hands = Cards.Names, reference, sanity, iterations = tri.Accuracy.Preflop
        }, Json));
        if (raised != null)
        {
            var view = Tree("base").ThreeBet(raised);
            Write(Path.Combine(folder,"three-reference.json"), JsonSerializer.SerializeToUtf8Bytes(new {
                source, hands = Cards.Names, reference = view.Reference()
            }, Json));
        }
        int studySteps = checked(tri.Accuracy.Preflop * (experiment.DoubleIterations ? 2 : 1));
        // Keep the library identity check and reference file on the published
        // settings. Run the free baseline at the same depth as both locks.
        if (experiment.DoubleIterations) control = Tree("base").Solve(studySteps, cancel);
        var trained = new Dictionary<string,Result> { ["base"] = control };
        foreach (var name in experiment.Tests.SelectMany(t => t.Profiles).Distinct())
        {
            if (trained.ContainsKey(name)) continue;
            var game = Tree(name);
            var r = game.Solve(studySteps, cancel, experiment.BbLocks?.GetValueOrDefault(name));
            trained.Add(name,r);
            log($"{name} BTN {r.OpenRate:P2}, BB call {Engine.Frequency(r.Spots.Single(s => s.Id == bbId),1):P2}, gain {r.Gain:F8}bb");
        }
        var tests = experiment.Tests.Select(t =>
        {
            var test = Tree(t.Prices);
            var testRaised = experiment.ThreeCenters == null ? null : test.ThreeBet(RaiseCenter(t.Prices));
            var prior = test.Score(control, control, control);
            var scores = t.Profiles.Select(name =>
            {
                var r = trained[name];
                var same = name == "base" ? prior : test.Score(r,r,r);
                var btn = name == "base" ? prior : test.Score(r,control,control);
                var bb = name == "base" ? prior : test.Score(control,control,r);
                var training = Tree(name);
                var pricesAtTest = training.PricesAgainst(test);
                // Compare both policies with exactly the same distribution
                // of opponent hands, including previously absent hands.
                var threeAtTest = testRaised == null ? null :
                    training.ThreeBet(RaiseCenter(name)).PricesAgainst(testRaised);
                // One move only. Replay the whole profile to retain all
                // blocker effects and the original strategy after this node.
                Result Swap(string id) => control with {
                    Spots = control.Spots.Select((s,i) => s.Id == id ? r.Spots[i] : s).ToList()
                };
                double[] first = name == "base" ? [0,0] : [
                    test.Score(control, control, Swap(bbId)).Value[2] - prior.Value[2],
                    test.Score(Swap(openId), control, control).Value[0] - prior.Value[0]
                ];
                return new { name, same, btn, bb, first, pricesAtTest, threeAtTest };
            }).ToArray();
            return new { t.Prices, scores };
        }).ToArray();
        string output = plan == null ? "base" : Path.GetFileNameWithoutExtension(plan);
        if (raised != null)
        {
            var responseId = published.Nodes.Single(n => n.Id == bbId).Actions.Single(a => a.Move == Move.ThreeBet).Next;
            var replies = trained.ToDictionary(t => t.Key, t => {
                var (conditional, payoffs) = Tree(t.Key).ButtonResponse(t.Value);
                var node = Solution.Pack("",stack,t.Value,[]).Nodes.Single(n => n.Id == responseId);
                var bb = t.Value.Spots.Single(s => s.Id == bbId);
                int raise = Array.FindIndex(bb.Choices, a => a.Move == Move.ThreeBet);
                return new { node, conditional, payoffs, bestRaise = bb.BestContinuation[raise] };
            });
            Write(Path.Combine(folder,output + ".responses.json"), JsonSerializer.SerializeToUtf8Bytes(new {
                source, hands = Cards.Names, replies
            }, Json));
        }
        var profiles = trained.ToDictionary(t => t.Key, t => new {
            t.Value.Gain, nodes = Solution.Pack("",stack,t.Value,[]).Nodes
                .Where(n => n.Id == openId || n.Id == response || n.Id == bbId)
        });
        Write(Path.Combine(folder, output + ".scores.json"),
            JsonSerializer.SerializeToUtf8Bytes(new { source, profiles, tests }, Json));
    }
}
