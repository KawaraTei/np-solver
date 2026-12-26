using System.Diagnostics;
using System.Text.Json;
using NpSolver;

internal static partial class Batch
{
    private enum SizeMode { Fixed, ChooseFour, Menu }
    private sealed record Search(Seat[] Defenders, double[] ThreeBets, double[] FourFactors,
        SizeMode Mode = SizeMode.Fixed, bool AddMinimum = false, bool AddReference = false,
        bool Flat = true, bool SwapPosition = false);
    private sealed record SizePlan(int Stack, string Opening, Search[] Searches);

    private static IEnumerable<DirectStudy> Candidates(Search s, Settings cfg, Seat opener,
        double[] range, int stack)
    {
        if (s.Defenders.Length == 0 || s.ThreeBets.Length > 12 || s.FourFactors.Length > 10 ||
            s.FourFactors.Any(x => !(x > 1)) || s.ThreeBets.Distinct().Count() != s.ThreeBets.Length)
            throw new ArgumentException("Invalid sizing grid.");
        double open = cfg.Sizing.Opens[(int)opener];
        foreach (var d in s.Defenders)
        {
            var sizes = cfg.SizesFor(opener, stack);
            var (three, four) = DirectStudy.Baseline(sizes, opener, d, stack);
            var lines = new List<RaiseLine>();
            foreach (var t in s.ThreeBets.Concat(s.AddReference ? [three] : Array.Empty<double>()).Distinct().Order())
            {
                var bets = s.FourFactors.Select(k => (double)Math.Round((decimal)t * (decimal)k, 1,
                    MidpointRounding.AwayFromZero)).ToList();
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

    private static object Summarize(Result result)
    {
        var (defender, opener, rake) = DirectStudy.Values(result);
        var root = result.Spots[1];
        var nodes = result.Spots.ToDictionary(n => n.Id);
        object[] Responses(Spot n, int level) => n.Choices.Select((a,i) =>
        {
            var next = a.Next == null ? null : nodes[a.Next];
            return (object)new { a.Move, a.To, Frequency = Engine.Frequency(n, i),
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
        var rules = new Rules(stack, cfg.Rake, cfg.Cap);
        var accuracy = cfg.Accuracy;
        var eq = new Equity();
        var trials = plan.Searches.SelectMany(s => Candidates(s, cfg, op, open.Mix, stack)).ToArray();
        if (trials.Length == 0) throw new ArgumentException("Empty sizing study.");
        var context = new { Algorithm = "direct-sizes-2", Stack = stack, Opener = op, Open = open.To,
            Source = plan.Opening, entry.Digest, cfg.Chance, cfg.Accuracy, cfg.Rake, cfg.Cap };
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
        var runouts = LoadRunouts(cfg, cache, eq, log, cancel);
        int outer = Math.Min(cfg.Workers, todo.Count);
        var sync = new object();
        Parallel.ForEach(todo, new ParallelOptions { MaxDegreeOfParallelism = outer, CancellationToken = cancel }, job =>
        {
            var timer = Stopwatch.StartNew();
            var trial = job.Value;
            var checkpoint = new RoundCheckpoint(Path.Combine(folder, ".rounds", job.Key + ".bin"),
                job.Key, null, TimeSpan.FromSeconds(30));
            var trend = new List<object>();
            var result = Engine.Solve(eq, rules, cfg.Sizing, op, runouts, accuracy, cfg.Workers / outer,
                (step, game) =>
                {
                    var prices = DirectStudy.Values(game);
                    trend.Add(new { step.Round, prices.Defender, prices.Opener, prices.Rake });
                }, cancel, checkpoint, trial);
            var summary = Summarize(result);
            var report = new { context, trial.Defender, trial.Flat, trial.SwapPosition, trial.Lines, summary, trend,
                Solution = Solution.Pack(job.Key, stack, result, checkpoint.History.ToList()) };
            var bytes = JsonSerializer.SerializeToUtf8Bytes(report, Json);
            Write(Path.Combine(folder, job.Key), bytes);
            lock (sync)
            {
                verified.Add(job.Key, Hash(bytes));
                Write(path, JsonSerializer.SerializeToUtf8Bytes(verified.OrderBy(k => k.Key).ToDictionary(), Json));
                checkpoint.Complete();
                var (hero, opponent, _) = DirectStudy.Values(result);
                string amounts = string.Join(" ", trial.Lines.Select(l => $"{l.ThreeBet}/{string.Join(',', l.FourBets)}"));
                log($"[{verified.Count}/{total}] {op} vs {trial.Defender} {amounts} EV {hero:F6} / {opponent:F6}bb gain {result.Gain / result.OpenRate:F6}bb {timer.Elapsed.TotalSeconds:F1}s");
            }
        });
    }
}
