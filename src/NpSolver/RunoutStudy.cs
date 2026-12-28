using System.Diagnostics;
using System.Text.Json;
using System.Text.RegularExpressions;
using NpSolver;

internal static partial class Batch
{
    private sealed record TurnStudy(string Id, string Turn, string[] Rivers);
    private sealed record StudyParent(Example Example, Street Flop, int Advance);
    private sealed record OpeningRate(string Move, double To, double Frequency, double[] Reply);
    private sealed record RiverPoint(string Card, int Iterations, double Cutoff, double[] Gain, double[] Ev,
        OpeningRate[] Lead, OpeningRate[] Ip);
    private sealed record RiverSeries(string Key, string Parent, int Advance, RiverPoint[] Points);

    // Each turn already holds both starting ranges. The 48 final cards share
    // those inputs, so do not write out the entire solved tree 48 more times.
    private static RiverPoint RiverSummary(Street street)
    {
        var result = street.Result;
        var lead = result.Nodes[0];
        var ip = result.Nodes[lead.Actions.Single(a => a.Move == "Check").Next!.Value];
        OpeningRate[] Rates(BoardDecision node) => Array.ConvertAll(node.Actions, a =>
            new OpeningRate(a.Move, a.To, a.Frequency, a.Move == "Check" ? [] :
                Array.ConvertAll(result.Nodes[a.Next!.Value].Actions, b => b.Frequency)));
        return new(street.Board[4], result.Iterations, street.Limits.Cutoff,
            result.Gain, result.Ev, Rates(lead), Rates(ip));
    }

    // Use the most frequent non-all-in size after a check, never the size
    // chosen most often by the particular hands that went on to see a card.
    private static int CalledBet(Street street)
    {
        var check = street.Result.Nodes[0].Actions.Single(a => a.Move == "Check");
        var ip = street.Result.Nodes[check.Next!.Value];
        var bet = ip.Actions.Where(a => a.Move == "Bet").MaxBy(a => a.Frequency)!;
        var call = street.Result.Nodes[bet.Next!.Value].Actions.Single(a => a.Move == "Call");
        return call.Advance!.Value;
    }

    public static void RunoutStudy(string spec, string library, string original, string planFile,
        string output, int workers, Action<string> log, CancellationToken cancel)
    {
        var book = JsonSerializer.Deserialize<Book>(File.ReadAllBytes(spec), Json)!;
        string data = Path.Combine(library, "data");
        var index = JsonSerializer.Deserialize<IndexFile>(File.ReadAllBytes(Path.Combine(data, "index.json")), Json)!;
        var (initial, source) = StartBoard(book, index, data);
        var jobs = JsonSerializer.Deserialize<TurnStudy[]>(File.ReadAllBytes(planFile), Json)!;
        if (workers < 1 || jobs.Length == 0 || jobs.DistinctBy(j => (j.Id, j.Turn)).Count() != jobs.Length)
            throw new ArgumentException("Use at least one worker and distinct flop/turn jobs.");
        var parents = new Dictionary<string, StudyParent>();
        foreach (var group in jobs.GroupBy(t => t.Id))
        {
            var b = book.Boards.Single(b => b.Id == group.Key);
            if (!Regex.IsMatch(b.Id, "^[a-z][a-z0-9-]{0,47}$") || b.Cards.Length != 5)
                throw new ArgumentException("Invalid flop ID or board.");
            var flop = ReadStreet(Path.Combine(original, b.Id, "f.json.gz"));
            var key = BoardInputs(book, index, source, null, initial, b.Cards[..3]).Key;
            if (flop.Key != key || !flop.Board.SequenceEqual(b.Cards[..3]) || flop.Source != source)
                throw new InvalidDataException($"Rebuild the normal flop solution for {b.Id}.");
            foreach (var j in group)
            {
                string[] board = [.. flop.Board, j.Turn];
                BoardCards.Mask(board);
                if (j.Rivers.Distinct().Count() != j.Rivers.Length)
                    throw new ArgumentException("Duplicate river.");
                foreach (var card in j.Rivers) BoardCards.Mask([.. board, card]);
            }
            parents.Add(b.Id, new StudyParent(b, flop, CalledBet(flop)));
            Directory.CreateDirectory(Path.Combine(output, b.Id));
        }
        int finished = 0;
        var options = new ParallelOptions { MaxDegreeOfParallelism = workers, CancellationToken = cancel };
        Parallel.ForEach(jobs, options, job =>
        {
            var (example, flop, called) = parents[job.Id];
            var clock = Stopwatch.StartNew();
            int solved = 0, reused = 0, above = 0;
            double high = 0;
            Street Solve(Street parent, int advance, string card, string originalName)
            {
                cancel.ThrowIfCancellationRequested();
                var start = parent.Result.Continuations[advance];
                if (!(start.Reach > 0)) throw new InvalidDataException($"Empty path {job.Id}/{originalName}");
                string[] board = [.. parent.Board, card];
                var (limits, key) = BoardInputs(book, index, source, parent.Key, start, board);
                string file = Path.Combine(output, job.Id, job.Turn + ".json.gz");
                Street? result = board.Length == 4 && File.Exists(file) ? ReadStreet(file) : null;
                if (result?.Key == key) ++reused;
                else
                {
                    string normal = Path.Combine(original, job.Id, originalName + ".json.gz");
                    result = board.SequenceEqual(example.Cards.Take(board.Length)) && File.Exists(normal)
                        ? ReadStreet(normal) : null;
                    if (result?.Key == key) ++reused;
                    else
                    {
                        var value = Calculate(board, start, limits, null, cancel);
                        result = new Street(key, source, parent.Key, board, start.Pot, start.Stack, start.Reach, limits, value);
                        ++solved;
                    }
                    if (board.Length == 4) SaveGzip(file, result);
                }
                double gap = 100 * result.Result.Gain.Sum() / result.Pot;
                if (gap > limits.TargetPercent) ++above;
                high = Math.Max(high, gap);
                return result;
            }
            string originalTurn = $"f-{called}";
            var turn = Solve(flop, called, job.Turn, originalTurn);
            double secs = clock.Elapsed.TotalSeconds;
            if (job.Rivers.Length > 0)
            {
                var check = turn.Result.Nodes[0].Actions.Single(a => a.Move == "Check");
                int behind = turn.Result.Nodes[check.Next!.Value].Actions.Single(a => a.Move == "Check").Advance!.Value;
                foreach (int at in new[] { behind, CalledBet(turn) })
                {
                    string path = Path.Combine(output, job.Id, $"{job.Turn}-{at}.series.json.gz");
                    string key = Hash(JsonSerializer.SerializeToUtf8Bytes(new {
                        version = "series-1", turn.Key, at, job.Rivers, book.Menu, book.Cutoff, book.MaxPairLoss,
                        book.Iterations, book.TargetPercent, book.Interval, index.Rake, index.Cap
                    }, Json));
                    RiverSeries? cached = null;
                    if (File.Exists(path))
                    {
                        using var input = File.OpenRead(path);
                        using var gz = new System.IO.Compression.GZipStream(input, System.IO.Compression.CompressionMode.Decompress);
                        cached = JsonSerializer.Deserialize<RiverSeries>(gz, Json);
                    }
                    if (cached?.Key == key)
                    {
                        reused += cached.Points.Length;
                        foreach (var p in cached.Points)
                        {
                            double gap = 100 * p.Gain.Sum() / turn.Result.Continuations[at].Pot;
                            if (gap > book.TargetPercent[2]) ++above;
                            high = Math.Max(high, gap);
                        }
                        continue;
                    }
                    var points = Array.ConvertAll(job.Rivers, card =>
                        RiverSummary(Solve(turn, at, card, $"{originalTurn}-{at}")));
                    SaveGzip(path, new RiverSeries(key, turn.Key, at, points));
                }
            }
            int done = Interlocked.Increment(ref finished);
            log($"{done}/{jobs.Length} {job.Id} {job.Turn} {turn.Result.Iterations} it {secs:F1}s turn; " +
                $"{solved} solved {reused} reused {above} above target, max {high:F3}% pot, {clock.Elapsed.TotalSeconds:F1}s total");
        });
    }
}
