using System.Diagnostics;
using System.IO.Compression;
using System.Text.Json;
using NpSolver;

internal static partial class Batch
{
    private static (BoardMenu First, BoardMenu Later, int[] Bets) ComparisonMenus(Book book, bool allSizes)
    {
        if (book.Menu.Bets.Length < 2 || book.Menu.RaisePot.Length != 2)
            throw new ArgumentException("This comparison needs two raise sizes and two different bets.");
        var custom = book.Menu.Flop;
        if (custom != null && (!allSizes || custom.Lead.Length != 0 || custom.Jam || custom.Cbet.Length == 0))
            throw new ArgumentException("For a custom CB menu use --sizes, no leads and no jam.");
        var bets = allSizes ? custom?.Cbet ?? book.Menu.Bets : [book.Menu.Bets[0]];
        bool raised = book.PotKind != FlopPot.SingleRaised;
        if (raised && (!allSizes || custom != null))
            throw new ArgumentException("Use the full flop sizing menu with --sizes in raised pots.");
        return (new([], book.Menu.RaisePot, false, new(raised ? bets : [], bets, false)),
            new([book.Menu.Bets[1]], [], false), bets);
    }

    private sealed record FlopLock(string Seat, string Source, double ReleasedGain);
    private sealed record HorizonSample(int Version, Street Street, BoardHorizon Horizon, double Seconds,
        [property: System.Text.Json.Serialization.JsonIgnore(Condition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull)]
        BoardPrices[]? Prices = null,
        [property: System.Text.Json.Serialization.JsonIgnore(Condition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull)]
        FlopAudit? Audit = null,
        [property: System.Text.Json.Serialization.JsonIgnore(Condition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull)]
        FlopLock? Lock = null);

    // A controlled experiment, kept outside the ordinary street library.
    // Both arms use identical first two rounds, card removal and rake.
    public static void Horizon(string file, string library, string output, string mode, string id,
        string stages, bool allSizes, string? probe, bool prices, string? paired, string? lockSeat,
        string? checkpointAt, Action<string> log, CancellationToken cancel)
    {
        if (mode is not ("turn" or "river")) throw new ArgumentException("Choose turn or river.");
        var book = JsonSerializer.Deserialize<Book>(File.ReadAllBytes(file), Json)!;
        var example = book.Boards.Single(b => b.Id == id);
        if (!System.Text.RegularExpressions.Regex.IsMatch(id, "^[a-z][a-z0-9-]{0,47}$") || example.Cards.Length is not (3 or 5))
            throw new ArgumentException("Invalid board.");
        int[] points = stages.Split(',').Select(int.Parse).ToArray();
        if (points.Length == 0 || points[0] < 1 || !points.SequenceEqual(points.Distinct().Order()))
            throw new ArgumentException("Use increasing positive measurement steps.");
        int[] saves = checkpointAt?.Split(',').Select(int.Parse).ToArray() ?? [];
        if (saves.Any(n => n == points[^1] || !points.Contains(n)))
            throw new ArgumentException("--checkpoint-at accepts only intermediate measurement steps.");
        var data = Path.Combine(library, "data");
        var index = JsonSerializer.Deserialize<IndexFile>(File.ReadAllBytes(Path.Combine(data, "index.json")), Json)!;
        if (book.PotKind != FlopPot.SingleRaised && paired != null) throw new ArgumentException("Locks and paired audits require a checked flop.");
        var (initial, source) = StartBoard(book, index, data, experiment: true);
        var board = example.Cards[..3];
        double cutoff = BoardCards.EffectiveCutoff(board, initial.Ranges, book.Cutoff, book.MaxPairLoss);
        // An experiment may vary the flop alone. Never let an extra flop
        // size change the shared turn or river bet.
        var (first, betting, bets) = ComparisonMenus(book, allSizes);
        // Turn-only control: leave every flop action unchanged.
        if (probe != null)
        {
            if (mode != "turn" || !allSizes || bets.Length < 3)
                throw new ArgumentException("Use a multi-size menu with turn --sizes for a probe.");
            // A custom flop can include 50% without adding it to the turn.
            var turn = book.Menu with { Flop = null, Jam = false };
            betting = probe switch
            {
                "turn-bets" => turn with { RaisePot = [] },
                "turn-raises" => turn,
                _ => throw new ArgumentException("Unknown menu probe.")
            };
        }
        var horizon = new BoardHorizon(betting, mode == "river" ? betting : null);
        var rules = new Rules(initial.Stack, index.Rake, index.Cap);
        string folder = Path.Combine(output, id);
        if (allSizes) folder = Path.Combine(folder, "sizes");
        if (probe != null) folder = Path.Combine(folder, probe);
        if (lockSeat != null) folder = Path.Combine(folder, "lock-" + lockSeat);
        Directory.CreateDirectory(folder);
        string Sample(int n) => Path.Combine(folder, $"{mode}-{n}.json.gz");
        Limits SettingsAt(int n) => new(first, cutoff, index.Rake, index.Cap, n, n, 0);
        string? lockedSource = null;
        string Key(int n, BoardHorizon? alternative = null)
        {
            var key = Hash(JsonSerializer.SerializeToUtf8Bytes(new {
                version = "horizon-2", source, initial, board, limits = SettingsAt(n), horizon = alternative ?? horizon
            }, Json));
            return lockedSource == null ? key : Hash(JsonSerializer.SerializeToUtf8Bytes(new { key, lockSeat, lockedSource }, Json));
        }
        BoardResult? shorter = null;
        if (paired != null)
        {
            if (mode != "river" || !allSizes || prices != (lockSeat == null))
                throw new ArgumentException("Expected a paired turn-only folder for a river solve.");
            int n = points[^1];
            using var input = File.OpenRead(Path.Combine(paired, id, "sizes", $"turn-{n}.json.gz"));
            using var gz = new GZipStream(input, CompressionMode.Decompress);
            var sample = JsonSerializer.Deserialize<HorizonSample>(gz, Json);
            if (sample is not { Version: 2 } || sample.Street.Key != Key(n, new(betting,null)) ||
                sample.Street.Result.Iterations != n)
                throw new InvalidDataException("Mismatch in paired turn sample.");
            shorter = sample.Street.Result;
            if (lockSeat != null)
                lockedSource = Hash(JsonSerializer.SerializeToUtf8Bytes(shorter.Nodes.Select(
                    node => node.Actions.Select(action => action.Mix)), Json));
        }
        bool Verified(int n)
        {
            if (!File.Exists(Sample(n))) return false;
            using var input = File.OpenRead(Sample(n));
            using var gz = new GZipStream(input, CompressionMode.Decompress);
            var sample = JsonSerializer.Deserialize<HorizonSample>(gz, Json);
            return sample is { Version: 2, Seconds: > 0 } && sample.Street.Key == Key(n) &&
                sample.Street.Result.Iterations == n && (!prices || n != points[^1] || sample.Prices is { Length: 2 }) &&
                (shorter == null || n != points[^1] || (lockSeat == null ? sample.Audit != null :
                    sample.Lock?.Seat == lockSeat && sample.Lock.Source == lockedSource));
        }

        string pause = Path.Combine(folder, mode + ".pause");
        string state = Path.Combine(folder, mode + ".training");
        if (!File.Exists(state) && points.All(Verified))
        {
            log($"{id} {mode} verified {points.Length} samples through {points[^1]}, skipping.");
            return;
        }
        // The measurement schedule is part of the identity: an intermediate
        // average cannot be reconstructed after training past that step.
        string identity = Hash(JsonSerializer.SerializeToUtf8Bytes(new { game = Key(points[^1]), points }, Json));
        cancel.ThrowIfCancellationRequested();
        using var process = Process.GetCurrentProcess();
        var cpuStart = process.TotalProcessorTime;
        var clock = Stopwatch.StartNew();
        var game = new BoardGame(board, initial.Ranges, initial.Pot, rules, first, cutoff, horizon);
        if (lockSeat != null) game.LockFirstDecision(shorter!, lockSeat == "BTN" ? 1 : 0);
        double priorTime = 0, priorCpu = 0;
        if (File.Exists(state))
        {
            (priorTime, priorCpu) = game.RestoreTraining(state, identity);
            if (game.Iterations >= points[^1] || !points.TakeWhile(n => n <= game.Iterations).All(Verified))
                throw new InvalidDataException("Missing or incompatible sample before checkpoint. Preserve this folder and check the inputs.");
            log($"{id} {mode} resuming after {game.Iterations}/{points[^1]} in {clock.Elapsed.TotalSeconds:F1}s");
        }
        double CpuTime() => priorCpu + (process.TotalProcessorTime - cpuStart).TotalSeconds;
        void SaveState()
        {
            var timer = Stopwatch.StartNew();
            log($"{id} {mode} saving training state at {game.Iterations}/{points[^1]}...");
            game.SaveTraining(state, identity, priorTime + clock.Elapsed.TotalSeconds, CpuTime());
            log($"Saved {state}, {new FileInfo(state).Length:N0} bytes in {timer.Elapsed.TotalSeconds:F1}s");
        }
        string variant = probe == null ? "" : $" {probe}";
        log($"{id} {mode}{variant} CB {string.Join("/", bets)} ready, working set {Environment.WorkingSet / 1048576} MiB");
        foreach (int end in points)
        {
            if (end <= game.Iterations) continue;
            while (game.Iterations < end)
            {
                // Stop only between complete pairs of player traversals.
                if (game.Iterations > 0 && (cancel.IsCancellationRequested || File.Exists(pause)))
                {
                    SaveState();
                    File.Delete(pause);
                    throw new OperationCanceledException();
                }
                game.Train(1);
                if (game.Iterations < end && game.Iterations % 20 == 0)
                    log($"{id} {mode} step {game.Iterations}/{points[^1]}");
            }
            var r = end == points[^1] ? game.Finish() : game.Snapshot();
            var street = new Street(Key(end), source, null, board, initial.Pot, initial.Stack, 1, SettingsAt(end), r);
            var pricesAtEnd = prices && end == points[^1] ? game.PriceAllHands(r) : null;
            var measured = shorter != null && lockSeat == null && end == points[^1] ? game.AuditFirstDecisions(r, shorter) : null;
            var locked = lockSeat != null && end == points[^1] ? new FlopLock(lockSeat, lockedSource!, game.ReleasedGain(r)) : null;
            double seconds = priorTime + clock.Elapsed.TotalSeconds;
            SaveGzip(Sample(end), new HorizonSample(2, street, horizon, seconds, pricesAtEnd, measured, locked));
            // Only checkpoint after publishing the matching sample. The save
            // schedule does not affect the training identity or the policy.
            if (saves.Contains(end)) SaveState();
            var aggressor = book.PotKind == FlopPot.ThreeBet ? r.Nodes[0] : r.Nodes[r.Nodes[0].Actions[0].Next!.Value];
            var cbs = aggressor.Actions.Where(a => a.Move == "Bet").ToArray();
            if (cbs.Length != bets.Length) throw new InvalidOperationException("CB amounts did not remain distinct.");
            var lines = cbs.Select(cb => {
                var defender = r.Nodes[cb.Next!.Value];
                var replies = string.Join(" ", defender.Actions.Select(a => $"{a.Move}{a.To:F2}={100*a.Frequency:F2}%"));
                return $"{cb.To:F2}bb={100*cb.Frequency:F2}% {replies}";
            });
            double cpu = CpuTime();
            log($"{id} {mode} {end} it {seconds:F1}s CPU {cpu:F1}s gain {100*r.Gain.Sum()/initial.Pot:F5}% pot " +
                $"ev {r.Ev[0]:F6}/{r.Ev[1]:F6} CB={100*cbs.Sum(a=>a.Frequency):F2}% " + string.Join(" | ",lines));
        }
        File.Delete(state);
        if (cancel.IsCancellationRequested || File.Exists(pause))
        {
            File.Delete(pause);
            throw new OperationCanceledException();
        }
    }
}
