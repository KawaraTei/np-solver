using System.Diagnostics;
using System.IO.Compression;
using System.Text.Json;
using System.Text.RegularExpressions;
using NpSolver;

internal static partial class Batch
{
    private enum FlopPot { SingleRaised, ThreeBet, FourBet }
    // Local horizon experiments only. Seat order is BB, BTN.
    private sealed record ProbeRanges(string Parent, double[][] Weights);
    private sealed record Example(string Id, string Type, string[] Cards);
    private sealed record Book(int Stack, string Opening, BoardMenu Menu, double Cutoff,
        [property: System.Text.Json.Serialization.JsonRequired] double MaxPairLoss,
        int[] Iterations, int[] Interval, double[] TargetPercent, Example[] Boards,
        [property: System.Text.Json.Serialization.JsonIgnore(Condition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingDefault)]
        FlopPot PotKind = FlopPot.SingleRaised,
        [property: System.Text.Json.Serialization.JsonIgnore(Condition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull)]
        ProbeRanges? ProbeRanges = null);
    private sealed record Limits(BoardMenu Menu, double Cutoff, double Rake, double Cap,
        int Iterations, int Interval, double TargetPercent);
    private sealed record Street(string Key, string Source, string? Parent, string[] Board, double Pot,
        double Stack, double Reach, Limits Limits, BoardResult Result);
    private sealed record Showdowns(string Source, string[] Cards, double Cutoff, BoardEquity Counts);

    // The same inputs must identify a street reached through the normal book
    // and through a comparison of alternative public cards.
    private static (Limits Limits, string Key) BoardInputs(Book book, IndexFile index, string source,
        string? parent, BoardPass start, string[] board, int probe = 0)
    {
        int depth = board.Length - 3;
        double cutoff = BoardCards.EffectiveCutoff(board, start.Ranges, book.Cutoff, book.MaxPairLoss);
        var limits = new Limits(book.Menu, cutoff, index.Rake, index.Cap,
            probe > 0 ? probe : book.Iterations[depth], book.Interval[depth],
            probe > 0 ? 0 : book.TargetPercent[depth]);
        string key = Hash(JsonSerializer.SerializeToUtf8Bytes(new {
            version = "board-2", source, parent, start, board, limits
        }, Json));
        return (limits, key);
    }

    private static Street ReadStreet(string path)
    {
        using var input = File.OpenRead(path);
        using var gz = new GZipStream(input, CompressionMode.Decompress);
        return JsonSerializer.Deserialize<Street>(gz, Json)!;
    }

    private static void SaveGzip<T>(string path, T value)
    {
        using var buffer = new MemoryStream();
        using (var gz = new GZipStream(buffer, CompressionLevel.Fastest, true))
            JsonSerializer.Serialize(gz, value, Json);
        Write(path, buffer.ToArray());
    }

    private static (BoardPass, string) StartBoard(Book book, IndexFile index, string data, bool experiment = false)
    {
        if (book.ProbeRanges != null && (!experiment || book.PotKind != FlopPot.ThreeBet))
            throw new ArgumentException("Range probes require a 3-bet horizon experiment.");
        if (book.PotKind != FlopPot.SingleRaised && !experiment) throw new ArgumentException("Use horizon for raised-pot experiments.");
        if (!index.Hands.SequenceEqual(Cards.Names)) throw new InvalidDataException("Unexpected hand order.");
        var entry = index.Entries.Single(e => e.Stack == book.Stack && e.Opener == Seat.BTN &&
            e.Caller == Seat.SB && e.SolveOpen && !e.Field);
        var bytes = File.ReadAllBytes(Path.Combine(data, entry.File));
        if (Hash(bytes) != entry.Digest) throw new InvalidDataException("Preflop digest mismatch.");
        var tree = JsonSerializer.Deserialize<Solution>(bytes, Json)!;
        var nodes = tree.Nodes.ToDictionary(n => n.Id);
        var first = tree.Nodes[0];
        if (first.Actor != Seat.BTN || first.Id != book.Opening || tree.Stack != book.Stack)
            throw new InvalidDataException("Unexpected SRP opening.");
        var open = first.Actions.Single(a => a.Move == Move.Open);
        var sb = nodes[open.Next!];
        var bb = nodes[sb.Actions.Single(a => a.Move == Move.Fold).Next!];
        var call = bb.Actions.Single(a => a.Move == Move.Call);
        if (sb.Actor != Seat.SB || bb.Actor != Seat.BB || open.To != call.To)
            throw new InvalidDataException("Expected BTN open, SB fold, BB call.");
        if (book.PotKind != FlopPot.SingleRaised)
        {
            var raise = bb.Actions.Single(a => a.Move == Move.ThreeBet);
            var btn = nodes[raise.Next!];
            bool four = book.PotKind == FlopPot.FourBet;
            var reply = btn.Actions.Single(a => a.Move == (four ? Move.FourBet : Move.Call));
            var caller = four ? nodes[reply.Next!] : btn;
            var flat = caller.Actions.Single(a => a.Move == Move.Call);
            if (btn.Actor != Seat.BTN || btn.Paid != open.To || flat.Next != null ||
                caller.Actor != (four ? Seat.BB : Seat.BTN) || flat.To != (four ? reply.To : raise.To))
                throw new InvalidDataException("Expected a direct call closing the action.");
            // Multiply only a player's own actions along the path. The deal
            // traversal accounts for the opposing range and card removal.
            var ip = open.Mix.Zip(reply.Mix, (p,q) => p*q).ToArray();
            var oop = four ? raise.Mix.Zip(flat.Mix, (p,q) => p*q).ToArray() : raise.Mix;
            double raisedPot = Math.Round(caller.Pot + flat.To - caller.Paid, 2);
            string source = entry.Digest;
            if (book.ProbeRanges is { } probe)
            {
                if (probe.Parent != entry.Digest || probe.Weights.Length != 2 ||
                    probe.Weights.Any(row => row.Length != Cards.Classes || row.Max() != 1 ||
                        row.Any(x => !(x == 0 || x >= book.Cutoff && x <= 1))))
                    throw new InvalidDataException("Check parent and normalized per-combo ranges.");
                oop = probe.Weights[0];
                ip = probe.Weights[1];
                // Include the parent and both exact vectors in the sample
                // identity, independent of the input JSON's formatting.
                using var buffer = new MemoryStream();
                using var binary = new BinaryWriter(buffer);
                binary.Write(Convert.FromHexString(source));
                foreach (var row in probe.Weights)
                    foreach (double weight in row) binary.Write(weight);
                source = Hash(buffer.ToArray());
            }
            return (new(raisedPot, book.Stack - flat.To, 1,
                [BoardCards.Expand(oop), BoardCards.Expand(ip)]), source);
        }
        double pot = Math.Round(bb.Pot + call.To - bb.Paid, 2);
        return (new(pot, book.Stack - call.To, 1, [BoardCards.Expand(call.Mix), BoardCards.Expand(open.Mix)]),
            entry.Digest);
    }

    public static void Boards(string file, string library, string output, string[] args,
        Action<string> log, CancellationToken cancel)
    {
        var book = JsonSerializer.Deserialize<Book>(File.ReadAllBytes(file), Json)!;
        var data = Path.Combine(library, "data");
        var index = JsonSerializer.Deserialize<IndexFile>(File.ReadAllBytes(Path.Combine(data, "index.json")), Json)!;
        var (initial, source) = StartBoard(book, index, data);
        int probe = 0;
        bool equityOnly = false, flopOnly = false;
        var ids = new HashSet<string>();
        foreach (string arg in args)
        {
            if (arg.StartsWith("--probe=", StringComparison.Ordinal))
            {
                probe = int.Parse(arg[8..]);
                if (probe <= 0) throw new ArgumentException("Invalid probe count.");
            }
            else if (arg == "--equity-only") equityOnly = true;
            else if (arg == "--flop-only") flopOnly = true;
            else ids.Add(arg);
        }
        if ((probe > 0 && (equityOnly || flopOnly)) || (flopOnly && equityOnly) || (book.Menu.Flop != null && !flopOnly))
            throw new ArgumentException("Choose one diagnostic mode. A custom flop menu requires --flop-only.");
        if (book.Iterations.Length != 3 || book.Iterations.Any(n => n < 1) || book.Boards.Length == 0 ||
            book.Interval.Length != 3 || book.Interval.Any(n => n < 1) ||
            book.TargetPercent.Length != 3 || book.TargetPercent.Any(x => x < 0 || x > 100) ||
            book.Boards.DistinctBy(b => b.Id).Count() != book.Boards.Length ||
            ids.Except(book.Boards.Select(b => b.Id)).Any()) throw new ArgumentException("Invalid board selection.");
        foreach (var b in book.Boards)
        {
            if (!Regex.IsMatch(b.Id, "^[a-z][a-z0-9-]{0,47}$") || b.Cards.Length != 5)
                throw new ArgumentException("Invalid example.");
            BoardCards.Mask(b.Cards);
        }

        log($"BTN / BB SRP, pot {initial.Pot}bb, stack {initial.Stack}bb, rake {index.Rake:P1} cap {index.Cap}bb");
        foreach (var b in book.Boards.Where(b => ids.Count == 0 || ids.Contains(b.Id)))
        {
            string path = Path.Combine(output, b.Id);
            if (probe == 0)
            {
                Directory.CreateDirectory(path);
                string study = Path.Combine(path, "equity.json.gz");
                string[] board = b.Cards[..4];
                double cutoff = BoardCards.EffectiveCutoff(board[..3], initial.Ranges, book.Cutoff, book.MaxPairLoss);
                Showdowns? old = null;
                if (File.Exists(study))
                {
                    using var input = File.OpenRead(study);
                    using var gz = new GZipStream(input, CompressionMode.Decompress);
                    old = JsonSerializer.Deserialize<Showdowns>(gz, Json);
                }
                if (old?.Source != source || old.Cutoff != cutoff || !board.SequenceEqual(old.Cards))
                {
                    cancel.ThrowIfCancellationRequested();
                    var counts = BoardEquity.Build(board, initial.Ranges, cutoff);
                    SaveGzip(study, new Showdowns(source,board,cutoff,counts));
                    log($"{b.Id} showdown counts saved");
                }
                if (equityOnly) continue;
            }
            int count = 0;
            void Solve(string name, int depth, BoardPass start, string? parent)
            {
                cancel.ThrowIfCancellationRequested();
                string[] board = b.Cards[..(3 + depth)];
                var (limits, key) = BoardInputs(book, index, source, parent, start, board, probe);
                if (limits.Cutoff != book.Cutoff) log($"{b.Id}/{name} adjusted cutoff {limits.Cutoff:G4} after card removal");
                string target = Path.Combine(path, name + ".json.gz");
                BoardPass[]? next = null;
                if (probe == 0 && File.Exists(target))
                {
                    var old = ReadStreet(target);
                    if (old.Key == key) next = old.Result.Continuations;
                }
                if (next == null)
                {
                    var clock = Stopwatch.StartNew();
                    var result = Calculate(board, start, limits, depth == 0 ? log : null, cancel);
                    if (probe == 0)
                    {
                        var street = new Street(key, source, parent, board, start.Pot, start.Stack, start.Reach, limits, result);
                        SaveGzip(target, street);
                    }
                    next = result.Continuations;
                    log($"{b.Id}/{name} {string.Join("", board)} {result.Iterations} it {clock.Elapsed.TotalSeconds:F2}s " +
                        $"combos {result.Combos[0].Length}/{result.Combos[1].Length} " +
                        $"ev {result.Ev[0]:F5}/{result.Ev[1]:F5} gain {result.Gain.Sum():F5}bb " +
                        $"({100 * result.Gain.Sum() / start.Pot:F3}% pot) {next.Length} paths");
                }
                count++;
                if (flopOnly) return;
                for (int i = 0; i < next.Length; i++)
                {
                    if (next[i].Reach > 0) Solve(name + "-" + i, depth + 1, next[i], key);
                    if (probe != 0) break;
                }
            }
            Solve("f", 0, initial, null);
            log($"{b.Id} {count} streets including reused results");
        }
    }

    private static BoardResult Calculate(string[] board, BoardPass start, Limits limits,
        Action<string>? progress, CancellationToken cancel)
    {
        var rules = new Rules(start.Stack, limits.Rake, limits.Cap);
        var game = new BoardGame(board, start.Ranges, start.Pot, rules, limits.Menu, limits.Cutoff);
        int n = limits.Iterations;
        progress?.Invoke($"{string.Join("", board)} ready, working set {Environment.WorkingSet / 1048576} MiB");
        for (int i = 1; i <= n; i++)
        {
            game.Train(1, cancel);
            if (i < n && limits.TargetPercent > 0 && i % limits.Interval == 0)
            {
                double percent = 100 * game.Measure().Gain.Sum() / start.Pot;
                progress?.Invoke($"{string.Join("", board)} step {i}/{n}, gain {percent:F4}%");
                if (percent <= limits.TargetPercent) break;
            }
            else if (i == 1 || i % 60 == 0) progress?.Invoke($"{string.Join("", board)} step {i}/{n}");
        }
        return game.Finish();
    }
}
