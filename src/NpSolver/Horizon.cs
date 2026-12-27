using System.Diagnostics;
using System.Text.Json;
using NpSolver;

internal static partial class Batch
{
    // A controlled experiment, kept outside the ordinary street library.
    // Both arms use identical first two rounds, card removal and rake.
    public static void Horizon(string file, string library, string output, string mode, string id,
        string stages, bool allSizes, Action<string> log, CancellationToken cancel)
    {
        if (mode is not ("turn" or "river")) throw new ArgumentException("Choose turn or river.");
        var book = JsonSerializer.Deserialize<Book>(File.ReadAllBytes(file), Json)!;
        var example = book.Boards.Single(b => b.Id == id);
        if (!System.Text.RegularExpressions.Regex.IsMatch(id, "^[a-z][a-z0-9-]{0,47}$") || example.Cards.Length is not (3 or 5))
            throw new ArgumentException("Invalid board.");
        int[] points = stages.Split(',').Select(int.Parse).ToArray();
        if (points.Length == 0 || points[0] < 1 || !points.SequenceEqual(points.Distinct().Order()))
            throw new ArgumentException("Use increasing positive measurement steps.");
        if (book.Menu.Bets.Length < 2 || book.Menu.RaisePot.Length != 2)
            throw new ArgumentException("This comparison needs two raise sizes and two different bets.");
        var data = Path.Combine(library, "data");
        var index = JsonSerializer.Deserialize<IndexFile>(File.ReadAllBytes(Path.Combine(data, "index.json")), Json)!;
        var (initial, source) = StartBoard(book, index, data);
        var board = example.Cards[..3];
        double cutoff = BoardCards.EffectiveCutoff(board, initial.Ranges, book.Cutoff, book.MaxPairLoss);
        // An experiment may vary the flop alone. Never let an extra flop
        // size change the shared turn or river bet.
        var custom = book.Menu.Flop;
        if (custom != null && (!allSizes || custom.Lead.Length != 0 || custom.Jam || custom.Cbet.Length == 0))
            throw new ArgumentException("For a custom CB menu use --sizes, no leads and no jam.");
        var bets = allSizes ? custom?.Cbet ?? book.Menu.Bets : [book.Menu.Bets[0]];
        var first = new BoardMenu([], book.Menu.RaisePot, false, new([], bets, false));
        var betting = new BoardMenu([book.Menu.Bets[1]], [], false);
        var horizon = new BoardHorizon(betting, mode == "river" ? betting : null);
        var rules = new Rules(initial.Stack, index.Rake, index.Cap);
        string folder = Path.Combine(output, id);
        if (allSizes) folder = Path.Combine(folder, "sizes");
        Directory.CreateDirectory(folder);
        using var process = Process.GetCurrentProcess();
        var cpuStart = process.TotalProcessorTime;
        var clock = Stopwatch.StartNew();
        var game = new BoardGame(board, initial.Ranges, initial.Pot, rules, first, cutoff, horizon);
        log($"{id} {mode} CB {string.Join("/", bets)} ready, working set {Environment.WorkingSet / 1048576} MiB");
        int completed = 0;
        foreach (int end in points)
        {
            while (completed < end)
            {
                int batch = Math.Min(10, end - completed);
                game.Train(batch, cancel);
                completed += batch;
                if (completed < end && completed % 20 == 0) log($"{id} {mode} step {completed}/{points[^1]}");
            }
            var r = end == points[^1] ? game.Finish() : game.Snapshot();
            var limits = new Limits(first, cutoff, index.Rake, index.Cap, end, end, 0);
            string key = Hash(JsonSerializer.SerializeToUtf8Bytes(new {
                version = "horizon-2", source, initial, board, limits, horizon
            }, Json));
            var street = new Street(key, source, null, board, initial.Pot, initial.Stack, 1, limits, r);
            double seconds = clock.Elapsed.TotalSeconds;
            SaveGzip(Path.Combine(folder, $"{mode}-{end}.json.gz"), new {version=2, street, horizon, seconds});
            var btn = r.Nodes[r.Nodes[0].Actions[0].Next!.Value];
            var cbs = btn.Actions.Where(a => a.Move == "Bet").ToArray();
            if (cbs.Length != bets.Length) throw new InvalidOperationException("CB amounts did not remain distinct.");
            var lines = cbs.Select(cb => {
                var bb = r.Nodes[cb.Next!.Value];
                var replies = string.Join(" ", bb.Actions.Select(a => $"{a.Move}{a.To:F2}={100*a.Frequency:F2}%"));
                return $"{cb.To:F2}bb={100*cb.Frequency:F2}% {replies}";
            });
            double cpu = (process.TotalProcessorTime - cpuStart).TotalSeconds;
            log($"{id} {mode} {end} it {seconds:F1}s CPU {cpu:F1}s gain {100*r.Gain.Sum()/initial.Pot:F5}% pot " +
                $"ev {r.Ev[0]:F6}/{r.Ev[1]:F6} CB={100*cbs.Sum(a=>a.Frequency):F2}% " + string.Join(" | ",lines));
        }
    }
}
