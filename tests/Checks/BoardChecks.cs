using NpSolver;
using System.Runtime.Intrinsics;

internal static class BoardChecks
{
    private static void Near(double x, double expected)
    {
        if (!(Math.Abs(x - expected) < 1e-8)) throw new Exception($"{x} != {expected}");
    }

    private static Cards.Holding Get(string name) =>
        Cards.All.Single(h => h.Mask == BoardCards.Mask([name[..2], name[2..]]));

    private static double[] Range(params (string Name, double P)[] values)
    {
        var result = new double[Cards.Pairs];
        foreach (var (name, p) in values) result[BoardCards.ComboId(Get(name))] = p;
        return result;
    }

    public static void Run()
    {
        Near(BoardCards.ComboId(Get("AsAh")), 0);
        Near(BoardCards.ComboId(Get("AsAd")), 1);
        Near(BoardCards.ComboId(Get("2d2c")), 1325);
        Near(Cards.All.Select(BoardCards.ComboId).Distinct().Count(), 1326);
        string[] spades = ["Js","8s","3s","6d","Ks"];
        double[][] sharedAce = [
            Range(("As2s", 1), ("8h8d", .0001)),
            Range(("AsTs", 1), ("8h8c", .0001))
        ];
        // Both A♠ and 8♥ are shared, leaving just the two cross pairs.
        double cutoff = BoardCards.EffectiveCutoff(spades, sharedAce, .0005, .001);
        Near(cutoff, .00005);
        var recovered = new BoardGame(spades, sharedAce, 5.5, new(97.5), new([], [], false), cutoff);
        recovered.Train(1);
        var recoveredResult = recovered.Finish();
        Near(recoveredResult.Nodes[0].Mass[0], .5);
        Near(recoveredResult.Ev[0], 2.75);
        string[] cards = ["7h", "6h", "5s", "4c", "3d"];
        double[][] weights = [
            Range(("8h9h", 1), ("AdKs", 0.3), ("3d2h", 1), ("7hTh", 0.4)),
            Range(("8h9h", 0.1), ("8hTs", 1), ("KhKd", 0.55), ("AdKs", 0.4))
        ];
        // Brute force both private ranges, all runouts, ties, and collisions.
        foreach (int size in new[] { 3, 4, 5 })
        {
            var board = cards[..size];
            var mask = BoardCards.Mask(board);
            double mass = 0, wins = 0;
            foreach (var x in Cards.All.Where(h => weights[0][BoardCards.ComboId(h)] > 0))
            foreach (var y in Cards.All.Where(h => weights[1][BoardCards.ComboId(h)] > 0))
            {
                if ((x.Mask & y.Mask) != 0 || ((x.Mask | y.Mask) & mask) != 0) continue;
                double w = weights[0][BoardCards.ComboId(x)] * weights[1][BoardCards.ComboId(y)];
                void Deal(int left, ulong m, int start)
                {
                    if (left == 0)
                    {
                        int score = HandRank.Evaluate(x.Mask | m).CompareTo(HandRank.Evaluate(y.Mask | m));
                        mass += w;
                        wins += w * (1 + score) / 2;
                        return;
                    }
                    for (int i = start; i < 52; i++)
                        if (((m | x.Mask | y.Mask) & (1UL << i)) == 0)
                            Deal(left - 1, m | (1UL << i), i + 1);
                }
                Deal(5 - size, mask, 0);
            }
            var check = new BoardGame(board, weights, 5.5, new(97.5, .05, 4), new([], [], false));
            check.Train(2);
            var res = check.Finish();
            Near(res.Ev[0], 5.5 * .95 * wins / mass);
            Near(res.Ev.Sum(), 5.5 * .95);
            Near(res.Gain.Sum(), 0);
            Near(res.Nodes[0].Mass.Sum(), 1);
        }

        var menu = new BoardMenu([33, 75, 125], [50, 100], true);
        var limited = new BoardGame(cards[..3], weights, 5.5, new(97.5, .05, 4),
            menu with { Flop = new([33], [33, 50, 75, 125], false) });
        limited.Train(1);
        var sample = limited.Finish();
        Near(sample.Nodes[0].Actions.Length, 2);
        var ip = sample.Nodes[sample.Nodes[0].Actions[0].Next!.Value];
        Near(ip.Actions.Length, 5);
        Near(ip.Actions[2].To, 2.75);
        var response = sample.Nodes[ip.Actions[1].Next!.Value];
        Near(response.Actions[4].To, 97.5);
        Near(response.Actions[2].To, 6.39);
        var locked = BoardEquity.Build(["Qh","Jh","Th","2c"],
            [Range(("AhKh",1)),Range(("AsAd",1))],0);
        Near(locked.FlopDeals,990);
        // Price a deviation to the royal flush even though it never enters
        // the training range. AsAd is a legal opponent, AhAc is blocked.
        var absent = new BoardGame(["Qh","Jh","Th"],
            [Range(("4s3d",1)), Range(("AsAd",.5),("AhAc",1))], 5.5,
            new(97.5,.05,4), new([],[],false));
        absent.Train(1);
        var wide = absent.PriceAllHands(absent.Finish())[0];
        int royal = Array.IndexOf(wide.Combos, BoardCards.ComboId(Get("AhKh")));
        Near(wide.Combos.Length,1176);
        Near(wide.Mass[royal],.5);
        Near(wide.Best[royal],5.5*.95);
        Near(wide.Checkdown[royal],wide.Best[royal]);
        Near(locked.TurnDeals,44);
        Near(System.Buffers.Binary.BinaryPrimitives.ReadInt16LittleEndian(locked.Flop),990);
        Near(locked.Turn.Single(),44);
        var game = new BoardGame(cards[..4], weights, 5.5, new(97.5, .05, 4), menu);
        game.Train(5);
        game.Measure();
        game.Train(10);
        var measured = game.Measure();
        var handSnapshot = game.Snapshot();
        foreach (var node in handSnapshot.Nodes)
        foreach (var action in node.Actions)
            Near(action.Mix.Zip(node.Mass, (p, m) => p * m).Sum(), action.Frequency * node.Reach);
        var r = game.Finish();
        var control = new BoardGame(cards[..4], weights, 5.5, new(97.5, .05, 4), menu);
        control.Train(15);
        var uninterrupted = control.Finish();
        if (!measured.Ev.SequenceEqual(r.Ev) || !measured.Gain.SequenceEqual(r.Gain) ||
            !uninterrupted.Ev.SequenceEqual(r.Ev) || !uninterrupted.Gain.SequenceEqual(r.Gain))
            throw new Exception("Measurement affected training.");
        Near(r.Continuations.Length, 19);
        var checkEdge = r.Nodes[0].Actions[0];
        var bet = r.Nodes[checkEdge.Next!.Value].Actions[1];
        Near(bet.To, 1.82);
        var reply = r.Nodes[bet.Next!.Value];
        Near(reply.Actions[2].To, 6.39);
        Near(reply.Actions[3].To, 10.96);
        Near(reply.Actions[4].To, 97.5);
        var raise = reply.Actions[2];
        var next = r.Nodes[raise.Next!.Value];
        Near(next.Actions.Length, 3);
        Near(next.Actions[2].To, 97.5);
        var call = next.Actions[1];
        var pass = r.Continuations[call.Advance!.Value];
        Near(pass.Pot, 18.28);
        Near(pass.Stack, 91.11);
        Near(pass.Reach, next.Reach * call.Frequency);
        for (int h = 0; h < r.Combos[0].Length; h++)
        {
            int id = r.Combos[0][h];
            Near(pass.Ranges[0][id], weights[0][id] * checkEdge.Mix[h] * raise.Mix[h]);
        }
        for (int h = 0; h < r.Combos[1].Length; h++)
        {
            int id = r.Combos[1][h];
            Near(pass.Ranges[1][id], weights[1][id] * bet.Mix[h] * call.Mix[h]);
        }
        foreach (var node in r.Nodes)
        {
            Near(node.Actions.Sum(a => a.Frequency), 1);
            Near(node.Mass.Sum(), node.Reach);
            if (node.Actions[0].Move == "Fold")
                foreach (double value in node.Actions[0].Ev) Near(value, 0);
        }
        foreach (var (saved, final) in handSnapshot.Nodes.Zip(r.Nodes))
        foreach (var (x, y) in saved.Actions.Zip(final.Actions))
            if (!x.Mix.SequenceEqual(y.Mix) || !x.Ev.SequenceEqual(y.Ev))
                throw new Exception("Snapshot differs from a final measurement.");

        var shortRound = new BettingRound(550, 480, menu);
        var small = shortRound.Nodes[shortRound.Nodes[0].Edges[1].Child!.Value];
        Near(small.Edges.Length, 3);
        Near(small.Edges[2].To, 480);
        var tiny = new BoardGame(cards, weights, 199, new(.75, .05, 4), menu);
        tiny.Train(4);
        var tinyResult = tiny.Finish();
        Near(tinyResult.Nodes[0].Actions.Length, 2);
        Near(tinyResult.Nodes[0].Actions[1].To, .75);
        Near(tinyResult.Ev.Sum(), 195);
        RiverLanes(cards[..4], weights);
        Horizon(cards[..3], weights);
        Console.WriteLine("Postflop checks passed (runouts, blockers, sizes, rake, ranges, horizon).");
    }

    private static void RiverLanes(string[] turn, double[][] weights)
    {
        // Reuse buffers as the public card changes, including rivers that
        // remove a previously live combo. Each lane has its own reach.
        var deals = new BoardDeals(turn, weights, 0);
        for (int h = 0; h < 2; h++)
        {
            int width = deals.Ranges[h].Width;
            var other = deals.Ranges[1-h].Weights;
            var reach = other.Select((w,i) => Vector256.Create(w * .4, w * .6, i == 0 ? 0 : w, w / (i+1))).ToArray();
            double[][] open = [new double[width], new double[width]];
            double[][] reply = [new double[width], new double[width]];
            var scratch = new Vector256<double>[width];
            foreach (var river in deals.Next)
            {
                river.RiverPayoffs(h, reach, scratch, 15, 50, 33.725, 101.5, open, reply);
                double[] Pay(int lane, double half, double net)
                {
                    var row = reach.Select(x => x[lane]).ToArray();
                    var mass = new double[width];
                    var diff = new double[width];
                    river.Count(h, row, mass);
                    river.Difference(h, row, mass, diff);
                    return mass.Zip(diff, (m,d) => half*d + net*m).ToArray();
                }
                var bet = Pay(2, 0, 33.725-15).Zip(Pay(3, 50.75, .75), (a,b) => a+b);
                if (!open[0].SequenceEqual(Pay(0, 33.725*.5, 33.725*.5-15)) || !open[1].SequenceEqual(bet) ||
                    !reply[0].SequenceEqual(Pay(1, 0, -15)) || !reply[1].SequenceEqual(Pay(1, 50.75, .75)))
                    throw new Exception("Grouped river payoffs differ from separate showdowns.");
            }
        }
    }

    private static void Horizon(string[] flop, double[][] weights)
    {
        var rules = new Rules(97.5, .05, 4);
        var checks = new BoardMenu([], [], false);
        var bet = new BoardMenu([75], [], false);
        // All three flop bets compete for the same hands. At every size
        // BB can fold, call, or add half / all of the pot after calling.
        var menu = new BoardMenu([], [50,100], false, new([], [33,75,125], false));
        var tree = new BoardGame(flop, weights, 5.5, rules, menu, 0, new(bet,bet));
        tree.Train(3);
        var joint = tree.Finish();
        var btn = joint.Nodes[joint.Nodes[0].Actions.Single().Next!.Value];
        var shortTree = new BoardGame(flop, weights, 5.5, rules, menu, 0, new(bet,null));
        shortTree.Train(3);
        var shorter = shortTree.Finish();
        var audit = tree.AuditFirstDecisions(joint, shorter);
        var same = tree.AuditFirstDecisions(joint, joint);
        // Price the original one-move change independently using the
        // exported per-hand EVs and the river-aware opponent's reach.
        int[][] choices = [btn.Actions.Skip(1).Select(a=>a.Next!.Value).ToArray(), [1]];
        for (int s = 0; s < 2; ++s)
        {
            double improvement = 0;
            foreach (int id in choices[s])
            {
                var node = joint.Nodes[id];
                foreach (var (longer, earlier) in node.Actions.Zip(shorter.Nodes[id].Actions))
                for (int h = 0; h < joint.Combos[s].Length; h++)
                    improvement += node.Mass[h] * (longer.Mix[h] - earlier.Mix[h]) * longer.Ev[h];
            }
            Near(audit.Fixed[s], improvement);
            Near(same.Fixed[s], 0);
            Near(same.BestAfter[s], 0);
            Near(same.OpponentBest[s], 0);
            Near(same.CombinedEv[s], joint.Ev[s]);
            Near(same.CombinedGain[s], joint.Gain[s]);
            var locked = new BoardGame(flop, weights, 5.5, rules, menu, 0, new(bet,bet));
            locked.LockFirstDecision(shorter, s);
            locked.Train(1);
            var mid = locked.Snapshot();
            locked.Train(2);
            var constrained = locked.Finish();
            foreach (int id in choices[s])
            foreach (var stage in new[] { mid, constrained })
            foreach (var (prior,applied) in shorter.Nodes[id].Actions.Zip(stage.Nodes[id].Actions))
                if (!prior.Mix.SequenceEqual(applied.Mix)) throw new Exception("Locked strategy changed.");
            if (locked.ReleasedGain(constrained) + 1e-8 < constrained.Gain[s])
                throw new Exception("Relaxed best response worse than constrained.");
        }
        Near(joint.Continuations.Length, 10);
        Near(btn.Actions.Length, 4);
        Near(btn.Actions.Sum(a=>a.Frequency), 1);
        foreach (var (cb, amount) in btn.Actions.Skip(1).Zip(new[] {1.82,4.13,6.88}))
        {
            Near(cb.To, amount);
            var bb = joint.Nodes[cb.Next!.Value];
            Near(bb.Reach, cb.Frequency);
            Near(bb.Actions.Length, 4);
            Near(bb.Actions[2].To, amount + (5.5 + 2*amount)*.5);
            Near(bb.Actions[3].To, amount + 5.5 + 2*amount);
        }
        // If the river has no bets, dealing it explicitly must agree with
        // integrating out the remaining cards at the end of the turn.
        var shortcut = new BoardGame(flop, weights, 5.5, rules, checks, 0, new(bet, null));
        var explicitCards = new BoardGame(flop, weights, 5.5, rules, checks, 0, new(bet, checks));
        shortcut.Train(4);
        explicitCards.Train(4);
        var a = shortcut.Finish();
        var b = explicitCards.Finish();
        for (int s = 0; s < 2; ++s)
        {
            Near(a.Ev[s], b.Ev[s]);
            Near(a.Gain[s], b.Gain[s]);
        }

        // When the flop is forced check/check, the three-street result is
        // the weighted sum of independent turn solves with river betting.
        // The independent turn games keep ordinary policies, whereas the
        // three-street tree reconstructs fold/call/raise in shared buffers.
        var late = new BoardMenu([75], [50], false);
        var round = new BettingRound(550, 9750, late);
        Near(round.Nodes.Count(n => n.Facing == 413), 2);
        foreach (var node in round.Nodes.Where(n => n.Facing == 413))
        {
            Near(node.Edges.Length, 3);
            Near(node.Edges[2].To, 1101);
        }
        Near(round.Matched.Count, 5);
        BoardGame NewGame() => new(flop, weights, 5.5, rules, checks, 0, new(late, late));
        var deep = NewGame();
        deep.Train(2);
        deep.Snapshot();
        string path = Path.Combine(Path.GetTempPath(), $"np-solver-{Guid.NewGuid():N}.training");
        var continued = NewGame();
        try
        {
            deep.SaveTraining(path, "checkpoint", 2.25, 1.5);
            var times = continued.RestoreTraining(path, "checkpoint");
            Near(continued.Iterations, 2);
            Near(times.Seconds, 2.25);
            Near(times.CpuSeconds, 1.5);
            void Reject(string key)
            {
                try { NewGame().RestoreTraining(path, key); }
                catch (InvalidDataException) { return; }
                throw new Exception("Invalid board checkpoint accepted.");
            }
            Reject("other");
            using (var f = File.Open(path, FileMode.Open, FileAccess.ReadWrite))
            {
                f.Position = f.Length / 2;
                int data = f.ReadByte();
                f.Position--;
                f.WriteByte((byte)(data ^ 1));
            }
            Reject("checkpoint");
        }
        finally { File.Delete(path); }
        deep.Train(2);
        var snapshot = deep.Snapshot();
        var result = deep.Finish();
        continued.Train(2);
        if (System.Text.Json.JsonSerializer.Serialize(result) != System.Text.Json.JsonSerializer.Serialize(continued.Finish()))
            throw new Exception("Pausing changed the board result.");
        double[] ev = new double[2], gain = new double[2];
        double total = 0;
        foreach (char rank in "AKQJT98765432")
        foreach (char suit in "shdc")
        {
            string card = $"{rank}{suit}";
            if (flop.Contains(card)) continue;
            string[] board = [.. flop, card];
            ulong mask = BoardCards.Mask(board);
            double mass = 0;
            foreach (var x in Cards.All.Where(h => weights[0][BoardCards.ComboId(h)] > 0))
            foreach (var y in Cards.All.Where(h => weights[1][BoardCards.ComboId(h)] > 0))
                if ((x.Mask & y.Mask) == 0 && (mask & (x.Mask | y.Mask)) == 0)
                    mass += weights[0][BoardCards.ComboId(x)] * weights[1][BoardCards.ComboId(y)];
            if (mass == 0) continue;
            var known = new BoardGame(board, weights, 5.5, rules, late, stableTies:true);
            known.Train(4);
            var turn = known.Finish();
            total += mass;
            for (int s = 0; s < 2; ++s)
            {
                ev[s] += mass * turn.Ev[s];
                gain[s] += mass * turn.Gain[s];
            }
        }
        for (int s = 0; s < 2; ++s)
        {
            Near(snapshot.Ev[s], result.Ev[s]);
            Near(snapshot.Gain[s], result.Gain[s]);
            Near(result.Ev[s], ev[s] / total);
            Near(result.Gain[s], gain[s] / total);
        }
    }
}
