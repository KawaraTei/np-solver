using System.Collections.Concurrent;
using System.Diagnostics;
using System.Text.Json;
using NpSolver;

internal static partial class Batch
{
    private enum SizeMode { Fixed, ChooseFour, Menu }
    private sealed record Search(Seat[] Defenders, double[] ThreeBets, double[]? FourFactors = null,
        SizeMode Mode = SizeMode.Fixed, bool AddMinimum = false, bool AddReference = false,
        bool Flat = true, bool SwapPosition = false, double[]? FourBets = null);
    private sealed record SizePlan(int Stack, string Opening, Search[] Searches, bool Field = false, bool NoRake = false,
        ForcedFolds ForceFolds = ForcedFolds.None, double? ColdFour = null);

    private static IEnumerable<DirectStudy> Candidates(Search s, Settings cfg, Seat opener,
        double[] range, int stack)
    {
        var factors = s.FourFactors ?? [];
        if (s.Defenders.Length == 0 || s.ThreeBets.Length > 12 || factors.Length > 10 || s.FourBets?.Length > 10 ||
            factors.Any(x => !(x > 1)) || s.ThreeBets.Distinct().Count() != s.ThreeBets.Length)
            throw new ArgumentException("Invalid sizing grid.");
        double open = cfg.Sizing.Opens[(int)opener];
        foreach (var d in s.Defenders)
        {
            var sizes = cfg.SizesFor(opener, stack);
            var (three, four) = DirectStudy.Baseline(sizes, opener, d, stack);
            var lines = new List<RaiseLine>();
            foreach (var t in s.ThreeBets.Concat(s.AddReference ? [three] : Array.Empty<double>()).Distinct().Order())
            {
                var bets = factors.Select(k => (double)Math.Round((decimal)t * (decimal)k, 1,
                    MidpointRounding.AwayFromZero)).ToList();
                if (s.FourBets != null) bets.AddRange(s.FourBets);
                if (s.AddMinimum) bets.Add((double)(2 * (decimal)t - (decimal)open));
                if (s.AddReference && t == three) bets.Add(four);
                lines.Add(new(t, bets.Distinct().Order().ToArray()));
            }
            if (lines.Count == 0 || lines.Any(l => l.FourBets.Length == 0))
                throw new ArgumentException("Empty 3-bet or 4-bet menu.");
            DirectStudy Trial(params RaiseLine[] items) => new(d, range, items, s.Flat, s.SwapPosition);
            if (s.Mode == SizeMode.Menu) yield return Trial(lines.ToArray());
            else foreach (var line in lines)
            {
                if (s.Mode == SizeMode.ChooseFour) yield return Trial(line);
                else foreach (double f in line.FourBets) yield return Trial(new RaiseLine(line.ThreeBet, [f]));
            }
        }
    }

    // One fresh blind trial records the strategy of earlier seats. Work on
    // the first responder (which can never skip a seat) while it records.
    // Leave cheap trials that reuse the most seats until workers drain.
    private static IEnumerable<KeyValuePair<string, DirectStudy>> FieldOrder(
        Dictionary<string, DirectStudy> todo, string folder)
    {
        var recorder = todo.FirstOrDefault(j => j.Value.Defender >= Seat.SB &&
            !File.Exists(Path.Combine(folder, ".rounds", j.Key + ".bin"))).Key;
        if (recorder != null) yield return new(recorder, todo[recorder]);
        foreach (var job in todo.OrderBy(j => j.Value.Defender))
            if (job.Key != recorder) yield return job;
    }

    private static object Summarize(Result result, DirectStudy trial)
    {
        var (defender, opener, rake) = trial.Values(result);
        var root = trial.Decision(result);
        var nodes = result.Spots.ToDictionary(n => n.Id);
        object[] Responses(Spot n, int level) => n.Choices.Select((a,i) =>
        {
            var next = a.Next == null ? null : nodes[a.Next];
            double? passed = null;
            if (a.Move == Move.ThreeBet && next != null)
            {
                passed = 1;
                while (next.Actor != result.Opener)
                {
                    int fold = Array.FindIndex(next.Choices, c => c.Move == Move.Fold);
                    passed *= Engine.Frequency(next, fold);
                    next = nodes[next.Choices[fold].Next!];
                }
            }
            else if (a.Move != Move.FourBet) next = null;
            return (object)new { a.Move, a.To, Frequency = Engine.Frequency(n, i), Passed = passed,
                Next = next != null && level > 0 ? Responses(next, level - 1) : null };
        }).ToArray();
        return new { DefenderEv = defender, OpenerEv = opener, Rake = rake,
            Gain = result.Gain / result.OpenRate, Actions = Responses(root, 2) };
    }

    public static void Sizes(Settings settings, string library, string cache, string planPath, string folder,
        Action<string> log, CancellationToken cancel)
    {
        var plan = JsonSerializer.Deserialize<SizePlan>(File.ReadAllBytes(planPath), Json)!;
        int stack = plan.Stack;
        if (!settings.Stacks.Contains(stack)) throw new ArgumentException("Missing study stack.");
        var cfg = settings.ForStack(stack);
        string data = Path.Combine(library, "data");
        var index = JsonSerializer.Deserialize<IndexFile>(File.ReadAllBytes(Path.Combine(data, "index.json")), Json)!;
        var entry = index.Entries.Single(e => e.Stack == stack &&
            new Job(stack, e.Opener, "", e.Caller, e.SolveOpen, e.Field).Label == plan.Opening);
        if (Path.GetFileName(entry.File) != entry.File || !index.Hands.SequenceEqual(Cards.Names))
            throw new InvalidDataException("Invalid source.");
        var raw = File.ReadAllBytes(Path.Combine(data, entry.File));
        if (entry.Digest != Hash(raw)) throw new InvalidDataException("Changed source.");
        var source = JsonSerializer.Deserialize<Solution>(raw, Json)!;
        var op = source.Opener;
        var root = source.Nodes[0];
        var open = root.Actions.Single(a => a.Move == Move.Open);
        if (op != entry.Opener || root.Level != 1 || entry.Stack != source.Stack || root.Id != plan.Opening ||
            open.To != cfg.Sizing.Opens[(int)op] || index.Rake != cfg.Rake || index.Cap != cfg.Cap)
            throw new InvalidDataException("Use matching stack, open amount and rake.");
        // Keep validating the original source and locking its opening mix.
        // Only the game played after the open can be made rake-free.
        var rules = plan.NoRake ? new Rules(stack) : new Rules(stack, cfg.Rake, cfg.Cap);
        var accuracy = cfg.Accuracy;
        var eq = new Equity();
        if (!plan.Field && (plan.ForceFolds != ForcedFolds.None || plan.ColdFour.HasValue))
            throw new ArgumentException("Blind controls require a field study.");
        var trials = plan.Searches.SelectMany(s => Candidates(s, cfg, op, open.Mix, stack))
            .Select(t => t with { ForceFolds = plan.ForceFolds, ColdFour = plan.ColdFour }).ToArray();
        if (trials.Length == 0) throw new ArgumentException("Empty sizing study.");
        if (plan.Field && (cfg.ThreeWay == null || op >= Seat.SB ||
            trials.Any(t => !t.Flat || t.SwapPosition)))
            throw new ArgumentException("Field studies require a multi-seat model through BTN, natural position and flats.");
        var variant = plan.ForceFolds == ForcedFolds.None ? "" : "/" + plan.ForceFolds;
        if (plan.ColdFour.HasValue) variant += "/Cold-" + plan.ColdFour.Value;
        object context = plan.Field
            ? new { Algorithm = "field-sizes-1" + variant,
                Stack = stack, Opener = op, Open = open.To,
                Source = plan.Opening, entry.Digest, cfg.Chance, Accuracy = cfg.ThreeWay!.Accuracy,
                rules.Rake, rules.Cap, Field = true, Sizing = cfg.SizesFor(op, stack), cfg.ThreeWay.Samples,
                Squeeze = cfg.ThreeWay.Multiplier(stack, true) }
            : new { Algorithm = "direct-sizes-2", Stack = stack, Opener = op, Open = open.To,
                Source = plan.Opening, entry.Digest, cfg.Chance, cfg.Accuracy, rules.Rake, rules.Cap };
        Directory.CreateDirectory(folder);
        using var guard = new FileStream(Path.Combine(folder, ".sizes.lock"), FileMode.OpenOrCreate, FileAccess.Write,
            FileShare.None, 1, FileOptions.DeleteOnClose);
        var todo = new Dictionary<string, DirectStudy>();
        var verified = new Dictionary<string, string>();
        string path = Path.Combine(folder, "scan.json");
        var previous = File.Exists(path)
            ? JsonSerializer.Deserialize<Dictionary<string, string>>(File.ReadAllBytes(path), Json)! : [];
        foreach (var trial in trials)
        {
            trial.Check(stack, op, open.To);
            string key = Hash(JsonSerializer.SerializeToUtf8Bytes(new { context, trial }, Json));
            string file = $"{op}-{trial.Defender}-{key[..20]}.json";
            if (previous.TryGetValue(file, out var hash) && File.Exists(Path.Combine(folder, file)) &&
                hash == Hash(File.ReadAllBytes(Path.Combine(folder, file)))) verified[file] = hash;
            else todo.TryAdd(file, trial);
        }
        int total = verified.Count + todo.Count;
        log($"{verified.Count}/{total} sizing studies verified, {todo.Count} to solve");
        if (todo.Count == 0)
        {
            if (verified.Count != previous.Count) Write(path, JsonSerializer.SerializeToUtf8Bytes(verified, Json));
            return;
        }
        using var runouts = LoadRunouts(cfg, cache, eq, log, cancel);
        var projection = plan.Field ? LoadProjection(cfg, cache, eq, log, cancel) : null;
        var boards = plan.Field ? new ThreeBoards(cfg.Chance.Flops, cfg.Workers, log, cancel) : null;
        var field = plan.Field && todo.Count > 1 && op < Seat.BTN
            ? new Squeeze.OpeningField.SizeBatch(projection!, rules, cfg.SizesFor(op, stack), op,
                cfg.ThreeWay!.Multiplier(stack, true), open.Mix, runouts, boards!, cfg.ThreeWay.Accuracy)
            : null;
        int outer = Math.Min(cfg.Workers, todo.Count);
        var sync = new object();
        // A single multi-size menu can cost more than ten fixed pairs.
        // Claim just one case at a time so idle workers can take the next.
        var jobs = field == null ? todo.AsEnumerable() : FieldOrder(todo, folder);
        var queue = Partitioner.Create(jobs, EnumerablePartitionerOptions.NoBuffering);
        Parallel.ForEach(queue, new ParallelOptions { MaxDegreeOfParallelism = outer, CancellationToken = cancel }, job =>
        {
            var timer = Stopwatch.StartNew();
            var trial = job.Value;
            var checkpoint = new RoundCheckpoint(Path.Combine(folder, ".rounds", job.Key + ".bin"),
                job.Key, null, TimeSpan.FromSeconds(30));
            var trend = new List<object>();
            void Track(Progress step, Result game)
            {
                var prices = trial.Values(game);
                trend.Add(new { step.Round, prices.Defender, prices.Opener, prices.Rake });
            }
            int inside = cfg.Workers / outer;
            var result = field != null ? field.Solve(trial, inside, Track, cancel, checkpoint) : plan.Field
                ? new Squeeze.OpeningField(projection!, rules, cfg.SizesFor(op, stack), op,
                    cfg.ThreeWay!.Multiplier(stack, true), trial)
                    .Solve(runouts, boards!, cfg.ThreeWay.Accuracy, inside, Track, cancel, checkpoint)
                : Engine.Solve(eq, rules, cfg.Sizing, op, runouts, accuracy, inside, Track, cancel, checkpoint, trial);
            var summary = Summarize(result, trial);
            var report = new { context, trial.Defender, trial.Flat, trial.SwapPosition, trial.Lines, summary, trend,
                Solution = Solution.Pack(job.Key, stack, result, checkpoint.History.ToList()) };
            var bytes = JsonSerializer.SerializeToUtf8Bytes(report, Json);
            Write(Path.Combine(folder, job.Key), bytes);
            lock (sync)
            {
                verified.Add(job.Key, Hash(bytes));
                Write(path, JsonSerializer.SerializeToUtf8Bytes(verified.OrderBy(k => k.Key).ToDictionary(), Json));
                checkpoint.Complete();
                var (hero, opponent, _) = trial.Values(result);
                string amounts = string.Join(" ", trial.Lines.Select(l => $"{l.ThreeBet}/{string.Join(',', l.FourBets)}"));
                log($"[{verified.Count}/{total}] {op} vs {trial.Defender} {amounts} EV {hero:F6} / {opponent:F6}bb gain {result.Gain / result.OpenRate:F6}bb {timer.Elapsed.TotalSeconds:F1}s");
            }
        });
        if (field != null) log($"Reused earlier seats in {field.Reused}/{todo.Count} new sizing studies.");
    }
}
