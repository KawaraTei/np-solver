using System.Collections.Concurrent;
using System.Diagnostics;
using System.Security.Cryptography;
using System.Text.Json;
using System.Text.Json.Serialization;
using NpSolver;

internal sealed record Chance(int Flops, int Samples, int Seed,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] int? Turns = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] int? PublicFlops = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] int? StrengthDraws = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] RiverSignal? RiverSignal = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] RangeGrouping? RangeGrouping = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] FlopSignal? FlopSignal = null);
internal sealed record Line(Seat Opener, Seat Caller,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)] bool SolveOpen = false,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] int? Stack = null);
internal sealed record FieldSettings(int Stack, Seat[] Openers);
internal sealed record Focus(int Stack, int Turns, int Postflop, int? PublicFlops = null, int? StrengthDraws = null,
    RiverSignal? RiverSignal = null, RangeGrouping? RangeGrouping = null, FlopSignal? FlopSignal = null);
internal sealed record ActiveProfile(int Stack, Chance Chance, Accuracy Accuracy, MultiAccuracy? ThreeWayAccuracy);
internal sealed record ThreeSettings(Line[] Lines, double Squeeze, int Samples, MultiAccuracy Accuracy,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] FieldSettings? Field = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] int? SqueezePlusCallStack = null)
{
    public double? Multiplier(int stack, bool solveOpen) => solveOpen && stack == SqueezePlusCallStack ? null : Squeeze;
}
internal sealed record Settings(string Name, int[] Stacks, Seat[] Seats, double Rake, double Cap,
    Sizing Sizing, Chance Chance, Accuracy Accuracy, int Workers, int? LimpRounds = null, ThreeSettings? ThreeWay = null,
    Focus? Focus = null, bool ShareRunouts = false)
{
    // Expand the overrides once, before computing job keys, loading tables, or
    // reporting the model. Only the selected stack pays for a deeper tree.
    public Settings ForStack(int stack) => Focus is { } f && f.Stack == stack ? this with
    {
        Chance = Chance with { Turns = f.Turns, PublicFlops = f.PublicFlops ?? Chance.PublicFlops,
            StrengthDraws = f.StrengthDraws ?? Chance.StrengthDraws, RiverSignal = f.RiverSignal ?? Chance.RiverSignal,
            RangeGrouping = f.RangeGrouping ?? Chance.RangeGrouping, FlopSignal = f.FlopSignal ?? Chance.FlopSignal },
        Accuracy = Accuracy with { Postflop = f.Postflop },
        ThreeWay = ThreeWay == null ? null : ThreeWay with { Accuracy = ThreeWay.Accuracy with { HeadsUp = f.Postflop } },
        Focus = null
    } : this;

    public Accuracy For(Seat seat) => seat == Seat.SB && Sizing.SbIsolation != null && LimpRounds.HasValue
        ? Accuracy with { Rounds = LimpRounds.Value } : Accuracy;

    public Sizing SizesFor(Seat seat, int stack)
    {
        var lines = Sizing.Direct?.Lines.Where(l => l.Opener == seat).ToArray();
        return Sizing with {
            SbIsolation = seat == Seat.SB ? Sizing.SbIsolation : null,
            Direct = Sizing.Direct?.Stack == stack && lines is { Length: > 0 } ? new(stack, lines) : null
        };
    }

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
        if (ThreeWay is { } tri)
        {
            if ((tri.Lines.Length == 0 && tri.Field == null) ||
                tri.Lines.DistinctBy(l => (l.Opener, l.Caller, l.SolveOpen)).Count() != tri.Lines.Length ||
                tri.Lines.Any(l => !Seats.Contains(l.Opener) || l.Opener >= l.Caller || l.Caller >= Seat.BB ||
                    l.Stack.HasValue && !Stacks.Contains(l.Stack.Value)) ||
                !(tri.Squeeze is >= 2 and <= 12) || tri.Samples is < 32 or > 131072)
                throw new ArgumentException("Check the three-handed lines, squeeze multiplier and sample count.");
            if (tri.Field is { } field && (!Stacks.Contains(field.Stack) || field.Openers.Length == 0 ||
                field.Openers.Distinct().Count() != field.Openers.Length ||
                field.Openers.Any(s => s >= Seat.SB || !Seats.Contains(s))))
                throw new ArgumentException("Select a listed field stack and distinct openers up through BTN.");
            if (tri.SqueezePlusCallStack is int depth && (!Stacks.Contains(depth) ||
                tri.Field?.Stack != depth && !tri.Lines.Any(l => l.SolveOpen && (l.Stack == null || l.Stack == depth))))
                throw new ArgumentException("Choose a stack with jointly solved opening decisions for squeezePlusCallStack.");
            tri.Accuracy.Check();
        }
        if (Chance.Turns is < 2 or > 8 || Chance.Flops * (Chance.Turns ?? 1) > 64)
            throw new ArgumentException("Use 2–8 turn groups per flop with at most 64 flop/turn combinations.");
        if (Chance.PublicFlops is not (null or 2 or 4))
            throw new ArgumentException("Choose two or four public flop groups or omit publicFlops.");
        if (Chance.StrengthDraws is < 1 or > Runouts.MaxDraws)
            throw new ArgumentException($"Use 1–{Runouts.MaxDraws} strength draws.");
        if (Chance.RiverSignal is { } signal && !Enum.IsDefined(signal))
            throw new ArgumentException("Choose a supported public river observation.");
        if (Chance.RangeGrouping is { } grouping && !Enum.IsDefined(grouping))
            throw new ArgumentException("Choose rangeGrouping from " + string.Join(", ", Enum.GetNames<RangeGrouping>()) + ".");
        if (Chance.FlopSignal is { } flop && (!Enum.IsDefined(flop) ||
            flop == FlopSignal.Distribution && Chance.PublicFlops == null))
            throw new ArgumentException("Choose High or Distribution for flopSignal. Distribution requires publicFlops.");
        if (Workers is < 1 or > 16 || Chance.Flops is < 4 or > 20 || Chance.Samples is < 1 or > 64)
            throw new ArgumentException("Use 1–16 workers, 4–20 flop groups, and 1–64 samples.");
        if (Focus is { } f)
        {
            if (!Stacks.Contains(f.Stack)) throw new ArgumentException("The focus stack must be one of the requested depths.");
            ForStack(f.Stack).Check();
        }
    }
}

internal sealed record Entry(int Stack, Seat Opener, string File, int Decisions, string Digest, Seat? Caller = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)] bool SolveOpen = false,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)] bool Field = false);
internal sealed record IndexFile(string Version, string Name, double Rake, double Cap, Sizing Sizing,
    Chance Chance, Accuracy Accuracy, string[] Hands, Entry[] Entries, int? LimpRounds = null, ThreeSettings? ThreeWay = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] ActiveProfile? Focus = null);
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

internal static partial class Batch
{
    private sealed record Job(int Stack, Seat Seat, string Key, Seat? Caller = null, bool SolveOpen = false, bool Field = false)
    {
        public string Label => Field ? Squeeze.OpeningField.Group(Seat) :
            Caller is { } c ? Squeeze.Group(Seat, c, SolveOpen) : Seat.ToString();
        public string File => $"{Stack}-{Label}-{Key}.json";
    }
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

    private static string EnsureRunouts(Settings cfg, string cacheDir, Equity eq, Action<string> log, CancellationToken cancel)
    {
        var c = cfg.Chance;
        int turns = c.Turns ?? 1;
        int groups = c.PublicFlops ?? 1;
        int draws = c.StrengthDraws ?? 1;
        var signal = c.RiverSignal ?? RiverSignal.None;
        var flop = c.FlopSignal ?? FlopSignal.High;
        string path = Path.Combine(cacheDir, Runouts.CacheName(c.Flops, c.Samples, c.Seed, turns, groups, draws, signal, flop));
        if (!File.Exists(path))
            Runouts.Prepare(path, eq, c.Flops, c.Samples, c.Seed, cfg.Workers, log, cancel, turns, groups, draws, signal, flop);
        return path;
    }

    public static void Prepare(Settings cfg, string cacheDir, int stack, Action<string> log, CancellationToken cancel)
    {
        cfg.Check();
        if (!cfg.Stacks.Contains(stack)) throw new ArgumentException("Unknown stack.");
        var profile = cfg.ForStack(stack);
        var eq = new Equity();
        var path = EnsureRunouts(profile, cacheDir, eq, log, cancel);
        log($"{Path.GetFileName(path)}: {new FileInfo(path).Length / 1048576.0:F1} MiB");
        if (profile.ThreeWay != null) LoadProjection(profile, cacheDir, eq, log, cancel);
    }

    private static Runouts LoadRunouts(Settings cfg, string cacheDir, Equity eq, Action<string> log, CancellationToken cancel)
    {
        var c = cfg.Chance;
        var path = EnsureRunouts(cfg, cacheDir, eq, log, cancel);
        log($"Loading {Path.GetFileName(path)}{(cfg.ShareRunouts ? " (shared)" : "")}");
        var table = Runouts.Load(path, eq, c.RangeGrouping ?? RangeGrouping.Table, cfg.ShareRunouts);
        if (table.Flops != c.Flops || table.Samples != c.Samples || table.Seed != c.Seed ||
            table.Turns != (c.Turns ?? 1) || table.PublicFlops != (c.PublicFlops ?? 1) ||
            table.StrengthDraws != (c.StrengthDraws ?? 1) || table.Signal != (c.RiverSignal ?? RiverSignal.None) ||
            table.Flop != (c.FlopSignal ?? FlopSignal.High))
        {
            table.Dispose();
            throw new InvalidDataException("Cache does not match config: " + path);
        }
        return table;
    }

    private static Projection LoadProjection(Settings cfg, string cacheDir, Equity eq, Action<string> log, CancellationToken cancel)
    {
        int samples = cfg.ThreeWay!.Samples, seed = cfg.Chance.Seed;
        string path = Path.Combine(cacheDir, ThreeWayChance.CacheName(samples, seed));
        ThreeWayChance chance;
        if (File.Exists(path))
        {
            log($"Loading {Path.GetFileName(path)}");
            chance = ThreeWayChance.Load(path, eq);
            if (chance.Samples != samples || chance.Seed != seed)
                throw new InvalidDataException("Three-hand cache does not match configuration.");
        }
        else
        {
            chance = ThreeWayChance.Build(eq, samples, seed, cfg.Workers, log, cancel);
            chance.Save(path);
        }
        return new Projection(eq, chance);
    }

    public static void Audit(Settings cfg, string cacheDir, int stack, string id, string[] hands,
        Action<string> log, CancellationToken cancel)
    {
        cfg = cfg.ForStack(stack);
        var opener = cfg.Seats.SingleOrDefault(s => id.Split('-', '.')[0] == s.ToString(), Seat.BB);
        var line = cfg.ThreeWay?.Lines.FirstOrDefault(l => (l.Stack == null || l.Stack == stack) &&
            id.Split('-')[0] == Squeeze.Group(l.Opener, l.Caller, l.SolveOpen));
        bool field = cfg.ThreeWay?.Field is { } f && f.Stack == stack && f.Openers.Contains(opener) &&
            id.Split('-')[0] == Squeeze.OpeningField.Group(opener);
        if (!cfg.Stacks.Contains(stack) || opener == Seat.BB || (id.Contains('.') && line == null && !field) ||
            hands.Length == 0 || hands.Any(h => !Cards.Names.Contains(h)))
            throw new ArgumentException("Check stack, decision ID and hand names.");
        Directory.CreateDirectory(cacheDir);
        var eq = new Equity();
        using var data = LoadRunouts(cfg, cacheDir, eq, log, cancel);
        var rules = new Rules(stack, cfg.Rake, cfg.Cap);
        Result Basic() => Engine.Solve(eq, rules, cfg.SizesFor(opener, stack), opener, data, cfg.For(opener), cfg.Workers, cancel: cancel);
        Result result;
        if (field)
        {
            var tri = cfg.ThreeWay!;
            var tree = new Squeeze.OpeningField(LoadProjection(cfg, cacheDir, eq, log, cancel), rules,
                cfg.SizesFor(opener, stack), opener, tri.Multiplier(stack, true));
            var boards = new ThreeBoards(cfg.Chance.Flops, cfg.Workers, log, cancel);
            result = tree.Solve(data, boards, tri.Accuracy, cfg.Workers, cancel: cancel);
        }
        else if (line == null) result = Basic();
        else
        {
            var tri = cfg.ThreeWay!;
            var range = line.SolveOpen ? null : Solution.Pack("", stack, Basic(), []).Nodes[0].Actions.Single(a => a.Move == Move.Open).Mix;
            var tree = new Squeeze(LoadProjection(cfg, cacheDir, eq, log, cancel), rules, cfg.SizesFor(opener, stack),
                opener, line.Caller, range, tri.Multiplier(stack, line.SolveOpen));
            var boards = new ThreeBoards(cfg.Chance.Flops, cfg.Workers, log, cancel);
            result = SqueezeEngine.Solve(tree, data, boards, tri.Accuracy, cfg.Workers, cancel: cancel);
        }
        var n = result.Spots.SingleOrDefault(n => n.Id == id) ?? throw new ArgumentException("Unknown decision " + id);
        log($"{stack}bb {id} {n.Actor} seed={cfg.Chance.Seed}  mix, average EV, best continuation EV, difference (bb)");
        foreach (var hand in hands)
        {
            int h = Array.IndexOf(Cards.Names, hand);
            for (int a = 0; a < n.Choices.Length; ++a)
            {
                double ev = n.Ev[a][h], best = n.BestContinuation[a][h];
                Console.WriteLine($"{hand,-3} {n.Choices[a].Move,-9} {n.Mix[a][h],11:P6} {ev,10:F6} {best,10:F6} {best - ev,10:F6}");
            }
        }
    }

    public static void Solve(Settings cfg, string output, string cacheDir, Action<string> log, CancellationToken cancel,
        params string[] selected)
    {
        cfg.Check();
        string data = Path.Combine(output, "data");
        Directory.CreateDirectory(data);
        Directory.CreateDirectory(cacheDir);
        using var guard = new FileStream(Path.Combine(data, ".solve.lock"), FileMode.OpenOrCreate, FileAccess.Write,
            FileShare.None, 1, FileOptions.DeleteOnClose);
        string indexPath = Path.Combine(data, "index.json");
        // Ignore unrelated branches in both the solver inputs and cache key.
        var profiles = cfg.Stacks.ToDictionary(stack => stack, cfg.ForStack);
        string Key(Seat seat, int stack)
        {
            var profile = profiles[stack];
            return Hash(JsonSerializer.SerializeToUtf8Bytes(new {
                Version = profile.Chance.Turns == null ? Version : "pf-turn-dcfr-1",
                cfg.Rake, cfg.Cap, Sizing = cfg.SizesFor(seat, stack),
                profile.Chance, Accuracy = profile.For(seat)
            }, Json))[..16];
        }
        var entries = new ConcurrentDictionary<string, Entry>();
        var jobs = (from stack in cfg.Stacks from seat in cfg.Seats select new Job(stack, seat, Key(seat, stack))).ToList();
        if (cfg.ThreeWay is { } multi)
        {
            if (multi.Field is { } field)
            foreach (var opener in field.Openers)
            {
                var profile = profiles[field.Stack];
                string key = Hash(JsonSerializer.SerializeToUtf8Bytes(new {
                    Algorithm = "field-1", cfg.Rake, cfg.Cap, Sizing = cfg.SizesFor(opener, field.Stack),
                    profile.Chance, Squeeze = multi.Multiplier(field.Stack, true), multi.Samples, profile.ThreeWay!.Accuracy
                }, Json))[..16];
                jobs.Add(new(field.Stack, opener, key, Field: true));
            }
            foreach (int stack in cfg.Stacks)
            foreach (var line in multi.Lines)
            {
                if (line.Stack.HasValue && stack != line.Stack.Value) continue;
                var profile = profiles[stack];
                var accuracy = profile.ThreeWay!.Accuracy;
                string key = line.SolveOpen ? Hash(JsonSerializer.SerializeToUtf8Bytes(new {
                    Algorithm = profile.Chance.Turns == null ? "joint-1" : "joint-turn-dcfr-1",
                    cfg.Rake, cfg.Cap, Sizing = cfg.SizesFor(line.Opener, stack),
                    profile.Chance, Squeeze = multi.Multiplier(stack, true), multi.Samples, Accuracy = accuracy
                }, Json))[..16] : Hash(JsonSerializer.SerializeToUtf8Bytes(new {
                    Algorithm = "sq-1", BaseKey = Key(line.Opener, stack), multi.Squeeze, multi.Samples, Accuracy = accuracy
                }, Json))[..16];
                jobs.Add(new(stack, line.Opener, key, line.Caller, line.SolveOpen));
            }
        }
        // A targeted run can populate one large solution at a time. Preserve
        // every other verified entry from the same configuration on disk.
        var requested = new HashSet<Job>();
        foreach (var id in selected)
        {
            var matches = jobs.Where(j => id == $"{j.Stack}" || id == $"{j.Stack}-{j.Label}").ToArray();
            if (matches.Length == 0) throw new ArgumentException($"No matching stack or tree: {id}");
            foreach (var j in matches)
            {
                requested.Add(j);
                if (j.Caller.HasValue && !j.SolveOpen) requested.Add(new(j.Stack, j.Seat, Key(j.Seat, j.Stack)));
            }
        }
        var previous = new Dictionary<string, Entry>();
        if (File.Exists(indexPath))
        {
            var catalog = JsonSerializer.Deserialize<IndexFile>(File.ReadAllBytes(indexPath), Json);
            if (catalog != null) previous = catalog.Entries.ToDictionary(e => e.File);
        }
        var pending = new List<Job>();
        foreach (var job in jobs)
        {
            string file = job.File, path = Path.Combine(data, file);
            if (previous.TryGetValue(file, out var old) && File.Exists(path) &&
                old.Stack == job.Stack && old.Opener == job.Seat && old.Caller == job.Caller && old.SolveOpen == job.SolveOpen &&
                old.Field == job.Field && old.Digest == Hash(File.ReadAllBytes(path)))
                entries[file] = old;
            else if (selected.Length == 0 || requested.Contains(job)) pending.Add(job);
        }

        object sync = new();
        ActiveProfile? info = null;
        if (cfg.Focus is { } f)
        {
            var profile = profiles[f.Stack];
            info = new(f.Stack, profile.Chance, profile.Accuracy, profile.ThreeWay?.Accuracy);
        }
        void SaveIndex()
        {
            var available = jobs.Select(j => j.File).Where(entries.ContainsKey).Select(name => entries[name]).ToArray();
            var catalog = new IndexFile(Version, cfg.Name, cfg.Rake, cfg.Cap, cfg.Sizing, cfg.Chance, cfg.Accuracy,
                Cards.Names, available, cfg.LimpRounds, cfg.ThreeWay, info);
            Write(indexPath, JsonSerializer.SerializeToUtf8Bytes(catalog, Json));
        }

        log($"{entries.Count}/{jobs.Count} verified from disk, {pending.Count} to solve");
        if (pending.Count == 0) { SaveIndex(); return; }
        var eq = new Equity();
        foreach (var batch in pending.GroupBy(j => profiles[j.Stack].Chance))
        {
            var profile = profiles[batch.First().Stack];
            using var runouts = LoadRunouts(profile, cacheDir, eq, log, cancel);
            Run(batch.Where(j => j.Caller == null && !j.Field).ToArray(), runouts);
            var additional = batch.Where(j => j.Caller != null || j.Field).ToArray();
            if (additional.Length == 0) continue;
            var projection = LoadProjection(profile, cacheDir, eq, log, cancel);
            var boards = new ThreeBoards(profile.Chance.Flops, cfg.Workers, log, cancel);
            Run(additional, runouts, projection, boards);
        }

        void Run(Job[] group, Runouts runouts, Projection? projection = null, ThreeBoards? boards = null)
        {
            if (group.Length == 0) return;
            var queue = new ConcurrentQueue<Job>(group);
            int concurrency = Math.Min(cfg.Workers, group.Length);
            int inside = Math.Max(1, cfg.Workers / concurrency);
            var options = new ParallelOptions { MaxDegreeOfParallelism = concurrency, CancellationToken = cancel };
            log($"Solving {concurrency} trees in parallel, {inside} worker(s) per tree");
            Parallel.For(0, concurrency, options, _ =>
            {
                while (queue.TryDequeue(out var job))
                {
                    cancel.ThrowIfCancellationRequested();
                    Process(job, inside, runouts, projection, boards);
                }
            });
        }

        void Process(Job job, int inside, Runouts runouts, Projection? projection, ThreeBoards? boards)
        {
            var profile = profiles[job.Stack];
            var timer = Stopwatch.StartNew();
            // Avoid repeated multi-megabyte writes for fast, shallow trees.
            var checkpoint = new RoundCheckpoint(Path.Combine(output, ".rounds", Path.ChangeExtension(job.File, ".bin")),
                job.File, log, TimeSpan.FromSeconds(30));
            var rules = new Rules(job.Stack, cfg.Rake, cfg.Cap);
            Result result;
            if (job.Field)
            {
                var tri = profile.ThreeWay!;
                var tree = new Squeeze.OpeningField(projection!, rules, cfg.SizesFor(job.Seat, job.Stack), job.Seat,
                    tri.Multiplier(job.Stack, true));
                result = tree.Solve(runouts, boards!, tri.Accuracy, inside, (p, r) =>
                {
                    var bb = r.Spots.First(n => n.Id == job.Label + "-BB");
                    log($"{job.Stack}bb {job.Label}  {p.Round}/{tri.Accuracy.Rounds}  open {r.OpenRate:P2}  BB call {Engine.Frequency(bb, 1):P2}  gain {p.Gain:F6}bb");
                }, cancel, checkpoint);
            }
            else if (job.Caller is { } caller)
            {
                double[]? range = null;
                if (!job.SolveOpen)
                {
                    var source = new Job(job.Stack, job.Seat, Key(job.Seat, job.Stack));
                    var first = JsonSerializer.Deserialize<Solution>(File.ReadAllBytes(Path.Combine(data, source.File)), Json)!;
                    range = first.Nodes[0].Actions.Single(a => a.Move == Move.Open).Mix;
                }
                var cfg3 = profile.ThreeWay!;
                var tree = new Squeeze(projection!, rules, cfg.SizesFor(job.Seat, job.Stack), job.Seat, caller, range,
                    cfg3.Multiplier(job.Stack, job.SolveOpen));
                result = SqueezeEngine.Solve(tree, runouts, boards!, cfg3.Accuracy, inside, (p, r) =>
                {
                    var response = r.Spots.First(n => n.Id == tree.ResponseId);
                    var bb = r.Spots.First(n => n.Id == tree.ResponseId + "-c");
                    log($"{job.Stack}bb {job.Label}  {p.Round}/{cfg3.Accuracy.Rounds}  open {r.OpenRate:P2}  {caller} call {Engine.Frequency(response, 1):P2}  BB call {Engine.Frequency(bb, 1):P2}  gain {p.Gain:F6}bb");
                }, cancel, checkpoint);
            }
            else
            {
                var accuracy = profile.For(job.Seat);
                result = Engine.Solve(eq, rules, cfg.SizesFor(job.Seat, job.Stack), job.Seat, runouts, accuracy, inside, (p, _) =>
                {
                    if (p.Round == 1 || p.Round % 5 == 0)
                        log($"{job.Stack}bb {job.Label}  {p.Round}/{accuracy.Rounds}  open {p.Open:P2}");
                }, cancel, checkpoint);
            }
            var history = checkpoint.History.ToList();
            var sol = Solution.Pack(job.Key, job.Stack, result, history);
            byte[] bytes = JsonSerializer.SerializeToUtf8Bytes(sol, Json);
            Write(Path.Combine(data, job.File), bytes);
            lock (sync)
            {
                entries[job.File] = new(job.Stack, job.Seat, job.File, sol.Nodes.Length, Hash(bytes), job.Caller, job.SolveOpen, job.Field);
                SaveIndex();
                checkpoint.Complete();
                log($"[{entries.Count}/{jobs.Count}] {job.Stack}bb {job.Label}  open {result.OpenRate:P2}  gain {result.Gain:F6}bb  delta {history[^1].RangeDelta:P2}  {bytes.Length / 1024.0:F0} KiB  {timer.Elapsed.TotalSeconds:F1}s");
            }
        }
    }
}
