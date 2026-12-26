using System.Collections.Concurrent;
using System.Diagnostics;
using System.Security.Cryptography;
using System.Text.Json;
using System.Text.Json.Serialization;
using NpSolver;

internal sealed record Chance(int Flops, int Samples, int Seed);
internal sealed record Settings(string Name, int[] Stacks, Seat[] Seats, double Rake, double Cap,
    Sizing Sizing, Chance Chance, Accuracy Accuracy, int Workers, int? LimpRounds = null)
{
    public Accuracy For(Seat seat) => seat == Seat.SB && Sizing.SbIsolation != null && LimpRounds.HasValue
        ? Accuracy with { Rounds = LimpRounds.Value } : Accuracy;

    public void Check()
    {
        if (string.IsNullOrWhiteSpace(Name) || Name.Length > 36 ||
            Stacks.Length is < 1 or > 100 || Stacks.Distinct().Count() != Stacks.Length ||
            Seats.Length == 0 || Seats.Any(s => s is < Seat.UTG or >= Seat.BB) ||
            Seats.Distinct().Count() != Seats.Length)
            throw new ArgumentException("Check the name, distinct stack depths and opening seats.");
        foreach (int stack in Stacks)
        {
            new Rules(stack, Rake, Cap).Check();
            if (stack < 5 || Sizing.Opens.Max() >= stack)
                throw new ArgumentException("Use stacks of at least 5bb, above the largest open.");
        }
        Sizing.Check();
        Accuracy.Check();
        if (LimpRounds.HasValue && Sizing.SbIsolation == null)
            throw new ArgumentException("limpRounds requires a BB isolation amount.");
        For(Seat.SB).Check();
        if (Workers is < 1 or > 16 || Chance.Flops is < 4 or > 20 || Chance.Samples is < 1 or > 64)
            throw new ArgumentException("Use 1–16 workers, 4–20 flop groups, and 1–64 samples.");
    }
}

internal sealed record Entry(int Stack, Seat Opener, string File, int Decisions, string Digest);
internal sealed record IndexFile(string Version, string Name, double Rake, double Cap, Sizing Sizing,
    Chance Chance, Accuracy Accuracy, string[] Hands, Entry[] Entries, int? LimpRounds = null);
internal sealed record ChoiceData(Move Move, double To, string? Next, double Frequency, double[] Mix, double[] Ev);
internal sealed record NodeData(string Id, Seat Actor, Seat? Defender, int Level, double Paid, double Facing,
    double Pot, double Probability, double[] Own, ChoiceData[] Actions);
internal sealed record Solution(string Id, int Stack, Seat Opener, Progress[] History, NodeData[] Nodes)
{
    public static Solution Pack(string id, int stack, Result result, List<Progress> progress)
    {
        double[] Round(double[] src, int digits) => Array.ConvertAll(src, x => Math.Round(x, digits));
        NodeData Convert(Spot n)
        {
            double path = 0;
            for (int i = 0; i < Cards.Classes; ++i)
                path += n.Reach[i] * Cards.Combos(i) / Cards.Pairs;
            var actions = n.Choices.Select((c, i) => new ChoiceData(c.Move, c.To, c.Next,
                Math.Round(Engine.Frequency(n, i), 8), Round(n.Mix[i], 5), Round(n.Ev[i], 5))).ToArray();
            return new(n.Id, n.Actor, n.Defender, n.Level, n.Paid, n.Facing, Math.Round(n.Pot, 5),
                Math.Round(path, 10), Round(n.OwnReach, 7), actions);
        }
        return new(id, stack, result.Opener, progress.ToArray(), result.Spots.Select(Convert).ToArray());
    }
}

internal static class Batch
{
    // Increment if solver semantics or schema change. Seat, stack and all numerical
    // inputs are part of the cache key, while job order and worker count are not.
    public const string Version = "pf-1";
    public static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web)
    {
        Converters = { new JsonStringEnumConverter(allowIntegerValues: false) },
        UnmappedMemberHandling = JsonUnmappedMemberHandling.Disallow,
        RespectRequiredConstructorParameters = true,
        RespectNullableAnnotations = true
    };
    public static Settings ReadSettings(string path)
    {
        var cfg = JsonSerializer.Deserialize<Settings>(File.ReadAllBytes(path), Json) ?? throw new InvalidDataException("Missing settings.");
        cfg.Check();
        return cfg;
    }

    private static string Hash(byte[] bytes) => Convert.ToHexStringLower(SHA256.HashData(bytes));
    private static void Write(string path, byte[] bytes)
    {
        string tmp = path + "." + Guid.NewGuid().ToString("N") + ".tmp";
        try
        {
            File.WriteAllBytes(tmp, bytes);
            File.Move(tmp, path, true);
        }
        finally { File.Delete(tmp); }
    }

    public static void Solve(Settings cfg, string output, string cacheDir, Action<string> log, CancellationToken cancel)
    {
        cfg.Check();
        string data = Path.Combine(output, "data");
        Directory.CreateDirectory(data);
        Directory.CreateDirectory(cacheDir);
        using var guard = new FileStream(Path.Combine(data, ".solve.lock"), FileMode.OpenOrCreate, FileAccess.Write,
            FileShare.None, 1, FileOptions.DeleteOnClose);
        string indexPath = Path.Combine(data, "index.json");
        // Only the SB first-in game uses the BB's isolation size after a limp.
        string Key(Seat seat) => Hash(JsonSerializer.SerializeToUtf8Bytes(new {
            Version, cfg.Rake, cfg.Cap, Sizing = seat == Seat.SB ? cfg.Sizing : cfg.Sizing with { SbIsolation = null },
            cfg.Chance, Accuracy = cfg.For(seat)
        }, Json))[..16];
        var keys = cfg.Seats.ToDictionary(s => s, Key);
        var entries = new ConcurrentDictionary<string, Entry>();
        string[] order = (from stack in cfg.Stacks from seat in cfg.Seats select $"{stack}-{seat}-{keys[seat]}.json").ToArray();
        var previous = new Dictionary<string, Entry>();
        if (File.Exists(indexPath))
        {
            var catalog = JsonSerializer.Deserialize<IndexFile>(File.ReadAllBytes(indexPath), Json);
            if (catalog != null) previous = catalog.Entries.ToDictionary(e => e.File);
        }
        List<(int Stack, Seat Seat, string File)> pending = [];
        int pos = 0;
        foreach (int stack in cfg.Stacks)
        foreach (var seat in cfg.Seats)
        {
            string file = order[pos++], path = Path.Combine(data, file);
            if (previous.TryGetValue(file, out var old) && File.Exists(path) &&
                old.Stack == stack && old.Opener == seat && old.Digest == Hash(File.ReadAllBytes(path)))
                entries[file] = old;
            else pending.Add((stack, seat, file));
        }

        object sync = new();
        void SaveIndex()
        {
            var available = order.Where(entries.ContainsKey).Select(name => entries[name]).ToArray();
            var catalog = new IndexFile(Version, cfg.Name, cfg.Rake, cfg.Cap, cfg.Sizing, cfg.Chance, cfg.Accuracy,
                Cards.Names, available, cfg.LimpRounds);
            Write(indexPath, JsonSerializer.SerializeToUtf8Bytes(catalog, Json));
        }

        log($"{entries.Count}/{order.Length} verified from disk, {pending.Count} to solve");
        if (pending.Count == 0) { SaveIndex(); return; }
        var eq = new Equity();
        var c = cfg.Chance;
        string pathCache = Path.Combine(cacheDir, Runouts.CacheName(c.Flops, c.Samples, c.Seed));
        Runouts runouts;
        if (File.Exists(pathCache))
        {
            log($"Loading {Path.GetFileName(pathCache)}");
            runouts = Runouts.Load(pathCache, eq);
            if (runouts.Flops != c.Flops || runouts.Samples != c.Samples || runouts.Seed != c.Seed)
                throw new InvalidDataException("Cache does not match config: " + pathCache);
        }
        else
        {
            runouts = Runouts.Build(eq, c.Flops, c.Samples, c.Seed, cfg.Workers, log, cancel);
            runouts.Save(pathCache);
        }
        int concurrency = Math.Min(cfg.Workers, pending.Count);
        var options = new ParallelOptions { MaxDegreeOfParallelism = concurrency, CancellationToken = cancel };
        int inside = Math.Max(1, cfg.Workers / concurrency);
        log($"Solving {concurrency} trees in parallel, {inside} worker(s) per tree");
        Parallel.ForEach(pending, options, job =>
        {
            var timer = Stopwatch.StartNew();
            var history = new List<Progress>();
            var rules = new Rules(job.Stack, cfg.Rake, cfg.Cap);
            var accuracy = cfg.For(job.Seat);
            var result = Engine.Solve(eq, rules, cfg.Sizing, job.Seat, runouts, accuracy, inside,
                (p, _) =>
                {
                    history.Add(p);
                    if (p.Round == 1 || p.Round % 5 == 0)
                        log($"{job.Stack}bb {job.Seat}  {p.Round}/{accuracy.Rounds}  open {p.Open:P2}");
                }, cancel);
            var sol = Solution.Pack(keys[job.Seat], job.Stack, result, history);
            byte[] bytes = JsonSerializer.SerializeToUtf8Bytes(sol, Json);
            Write(Path.Combine(data, job.File), bytes);
            lock (sync)
            {
                entries[job.File] = new(job.Stack, job.Seat, job.File, sol.Nodes.Length, Hash(bytes));
                SaveIndex();
                log($"[{entries.Count}/{order.Length}] {job.Stack}bb {job.Seat}  open {result.OpenRate:P2}  gain {result.Gain:F6}bb  delta {history[^1].RangeDelta:P2}  {bytes.Length / 1024.0:F0} KiB  {timer.Elapsed.TotalSeconds:F1}s");
            }
        });
    }
}
