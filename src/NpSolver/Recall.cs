using System.Text.Json;
using NpSolver;
using static NpSolver.Cards;

internal static partial class Batch
{
    internal static void Recall(string library, string cache, int stack, string id, string[] args,
        Action<string> log, CancellationToken cancel)
    {
        string dir = Path.Combine(library, "data");
        var index = JsonSerializer.Deserialize<IndexFile>(File.ReadAllBytes(Path.Combine(dir, "index.json")), Json)!;
        string group = id.Split('-')[0];
        var entry = index.Entries.Single(e => e.Stack == stack &&
            new Job(e.Stack, e.Opener, "", e.Caller, e.SolveOpen, e.Field).Label == group);
        if (Path.GetFileName(entry.File) != entry.File || !index.Hands.SequenceEqual(Names))
            throw new InvalidDataException("Invalid library.");
        var bytes = File.ReadAllBytes(Path.Combine(dir, entry.File));
        if (Hash(bytes) != entry.Digest) throw new InvalidDataException("Modified solution.");
        var tree = JsonSerializer.Deserialize<Solution>(bytes, Json)!;
        var focus = index.Focus?.Stack == stack ? index.Focus : null;
        var chance = focus?.Chance ?? index.Chance;
        bool coupled = entry.Field || entry.SolveOpen;
        int steps = coupled ? (focus?.ThreeWayAccuracy ?? index.ThreeWay!.Accuracy).HeadsUp :
            (focus?.Accuracy ?? index.Accuracy).Postflop;
        string normal = Runouts.CacheName(chance.Flops, chance.Samples, chance.Seed,
            chance.Turns ?? 1, chance.PublicFlops ?? 1, chance.StrengthDraws ?? 1, chance.RiverSignal ?? RiverSignal.None,
            chance.FlopSignal ?? FlopSignal.High);
        string file = normal;
        string? holdout = null;
        RangeGrouping? requested = null;
        int[]? flopPercent = null;
        var hands = new List<int>();
        foreach (var arg in args)
        {
            if (arg.StartsWith("--table=", StringComparison.Ordinal)) file = arg[8..];
            else if (arg.StartsWith("--replay=", StringComparison.Ordinal)) holdout = arg[9..];
            else if (arg.StartsWith("--flop-bets=", StringComparison.Ordinal))
            {
                if (flopPercent != null) throw new ArgumentException("Choose flop sizes once.");
                flopPercent = arg["--flop-bets=".Length..].Split(',').Select(int.Parse).ToArray();
            }
            else if (arg is "--range-table" or "--range-river" or "--range-all" or "--range-opponent" or "--range-outcomes")
            {
                if (requested.HasValue) throw new ArgumentException("Choose one grouping.");
                requested = arg switch {
                    "--range-opponent" => RangeGrouping.Opponent, "--range-outcomes" => RangeGrouping.Outcomes,
                    "--range-all" => RangeGrouping.All, "--range-river" => RangeGrouping.River, _ => RangeGrouping.Table
                };
            }
            else if (arg.StartsWith("--steps=", StringComparison.Ordinal)) steps = int.Parse(arg[8..]);
            else if (Array.IndexOf(Names, arg) is int h and >= 0) hands.Add(h);
            else throw new ArgumentException("Unknown hand " + arg);
        }
        if (file != Path.GetFileName(file) || holdout != Path.GetFileName(holdout) || steps is < 1 or > 10000)
            throw new ArgumentException("Specify a cache name and 1–10,000 steps.");
        if (hands.Count == 0) hands.AddRange(Enumerable.Range(0, Classes));

        var grouping = requested ?? chance.RangeGrouping ?? RangeGrouping.Table;
        var eq = new Equity();
        var rules = new Rules(stack, index.Rake, index.Cap);
        var nodes = tree.Nodes.ToDictionary(n => n.Id);
        static ChoiceData Action(NodeData n, Move move) => n.Actions.Single(a => a.Move == move);
        var root = tree.Nodes[0];
        if (tree.Stack != stack || tree.Opener != entry.Opener || root.Level != 1 || root.Id != group)
            throw new ArgumentException("Select a game solved from the first action.");
        var open = Action(root, Move.Open);
        double[] opening = open.Mix.ToArray();
        double[]? folded = null;
        // Match the solve: earlier folds are conditioned on the opener;
        // in a coupled game the last SB fold conditions both active hands.
        var bb = nodes[open.Next!];
        for (Seat d = tree.Opener + 1; d < Seat.BB; ++d)
        {
            if (bb.Actor != d || bb.Level != 2) throw new InvalidDataException("Unexpected response order.");
            var pass = Action(bb, Move.Fold);
            if (d == Seat.SB && coupled) folded = pass.Mix;
            else
            {
                for (int h = 0; h < Classes; ++h)
                {
                    double p = 0;
                    for (int v = 0; v < Classes; ++v) p += eq.Given[h * Classes + v] * pass.Mix[v];
                    opening[h] *= p;
                }
            }
            bb = nodes[pass.Next!];
        }
        if (bb.Id != id || bb.Actor != Seat.BB || bb.Level != 2)
            throw new ArgumentException("Expected the direct BB response " + bb.Id);
        var call = Action(bb, Move.Call);
        var three = Action(bb, Move.ThreeBet);
        var reply = nodes[three.Next!];
        var flat = Action(reply, Move.Call);
        if (reply.Actor != tree.Opener || call.Next != null || flat.Next != null || three.To >= stack)
            throw new ArgumentException("Both calls must close action before the flop.");
        double[] continued = opening.Zip(flat.Mix, (x, y) => x * y).ToArray();
        Projection? projection = null;
        if (folded != null)
        {
            string tri = ThreeWayChance.CacheName(index.ThreeWay!.Samples, chance.Seed);
            var model = ThreeWayChance.Load(Path.Combine(cache, tri), eq);
            if (model.Samples != index.ThreeWay.Samples || model.Seed != chance.Seed)
                throw new InvalidDataException("Wrong three-hand cache.");
            projection = new Projection(eq, model);
        }
        log($"{stack}bb {id} open {open.To} 3bet {three.To} {steps} steps. HU table {file}" +
            (normal == file ? "" : " (override, original " + normal + ")"));
        using var reader = new BinaryReader(File.OpenRead(Path.Combine(cache, file)));
        using var evaluation = holdout == null ? null : new BinaryReader(File.OpenRead(Path.Combine(cache, holdout)));
        var audit = new HandRecall(reader, eq, projection, folded, evaluation);
        if (audit.CacheName != file || audit.HoldoutName != holdout)
            throw new InvalidDataException("Table name and header disagree.");
        if (holdout != null) log($"Replay without adapting strategies on {holdout}");
        if (flopPercent != null) log($"Flop bet choices (% pot): {string.Join(", ", flopPercent)}");
        if (requested.HasValue || grouping != RangeGrouping.Table)
            log($"Range-based classification: {grouping} (training deals only).");
        var reached = audit.OpponentMass(opening);
        var called = audit.OpponentMass(continued);

        RecallReport Evaluate(string name, double to, double[] bbRange, double[] other)
        {
            double pot = bb.Pot + to - bb.Paid + to - open.To;
            var report = audit.Evaluate(rules, pot, stack - to, bbRange, other,
                Seat.BB.IsIpTo(tree.Opener), steps, cancel, grouping, flopPercent);
            var p = report.Pooled;
            log($"{name} pot={pot} pooled EV={p.Played - (to - bb.Paid):F5} " +
                $"BB response gain={p.Best - p.Played:F5} extra with hand={report.WeightedBest - p.Best:F5} " +
                $"both response gains={report.GameGain:F5} bb");
            if (p.Replay is { } test)
                log($"{name} replay EV={test.Played - (to - bb.Paid):F5} " +
                    $"BB response gain={test.Response - test.Played:F5} " +
                    $"extra with hand={report.ReplayedMean - test.Response:F5} bb");
            return report;
        }
        var first = Evaluate("call", call.To, call.Mix, opening);
        var raised = Evaluate("3bet-called", three.To, three.Mix, continued);
        static string Streets(double[] x) => "[" + string.Join(" ", x.Select(v => v.ToString("F3"))) + "]";
        if (holdout != null)
        {
            Console.WriteLine("Replay street order: " + (first.Pooled.Replay!.Betting.Length == 2 ?
                "flop, river" : "flop, turn, river") + " (bb)");
            foreach (var (label, report) in new[] { ("call", first), ("3bet-called", raised) })
            {
                var pool = report.Pooled.Replay!;
                var extra = pool.Responding.Select((v, k) =>
                    report.Hands.Sum(h => h.Weight * h.Replay!.Responding[k]) - v).ToArray();
                Console.WriteLine($"{label} betting {Streets(pool.Betting)}, extra with hand {Streets(extra)}");
            }
        }
        Console.WriteLine("EV from BB decision, fixed final ranges. BR gains use the same opponent policy (bb).");
        Console.WriteLine("hand  callEV  callBR+  called%  3b|called  3bBR+  3b-call shift   played minus checkdown (call / 3b when called, by flop group)");
        foreach (int h in hands)
        {
            var a = first.Hands[h];
            var b = raised.Hands[h];
            double changeA = a.Best - a.Played, changeB = b.Best - b.Played;
            double p = called[h] / reached[h];
            static string Detail(RecallValue v) => $"{v.Played - v.Checkdown,7:F3} [" +
                string.Join(" ", v.ByFlop.Select(x => x.ToString("F3"))) + "]";
            Console.WriteLine($"{Names[h],4} {a.Played - call.To + bb.Paid,7:F3} {changeA,8:F3} " +
                $"{p * 100,8:F3} {b.Played - three.To + bb.Paid,10:F3} {changeB,6:F3} " +
                $"{p * changeB - changeA,14:F3}   {Detail(a)} / {Detail(b)}");
        }
        if (holdout == null) return;
        Console.WriteLine("Replay: hand   callEV  callBR+  3b|called   3bBR+  3b-call shift   betting call / called   response call / called (bb)");
        foreach (int h in hands)
        {
            var a = first.Hands[h].Replay!;
            var b = raised.Hands[h].Replay!;
            double changeA = a.Response - a.Played, changeB = b.Response - b.Played;
            double p = called[h] / reached[h];
            Console.WriteLine($"replay  {Names[h],4}  {a.Played - call.To + bb.Paid,7:F3} {changeA,8:F3} " +
                $"{b.Played - three.To + bb.Paid,10:F3} {changeB,7:F3} {p * changeB - changeA,14:F3}   " +
                $"{Streets(a.Betting)} / {Streets(b.Betting)}   {Streets(a.Responding)} / {Streets(b.Responding)}");
        }
    }
}
