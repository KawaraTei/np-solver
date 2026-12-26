using NpSolver;
using static NpSolver.Cards;
using static Check;

static class TreeChecks
{
    private static readonly Sizing Sizes = new([2, 2, 2.3, 2.5, 3], 3.2, 4.2, 4.4, 2.25, 2.5);

    public static void Run(Equity eq)
    {
        var ten = new Rules(10);
        var hu = new Preflop(eq, ten, Sizes with { Opens = [2, 2, 2, 2, 10] }, Seat.SB);
        hu.Train(1000);
        var special = PushFold.Solve(eq, ten, 1000);
        var same = hu.Finish();
        Near(same.OpenRate, Mean(special.Push), .002, "General tree vs direct push/fold");
        That(same.Gain >= 0 && same.Gain < .0001, "HU gain");
        var rules = new Rules(100, .05, 4);
        CheckLimp(eq, rules);
        var direct = Sizes with { Direct = new(100, [new(Seat.BTN, Seat.BB, 13, 27), new(Seat.SB, Seat.BB, 10)]) };
        foreach (int stack in new[] { 100, 20, 25 })
        {
            var tree = new Preflop(eq, rules with { Stack = stack }, direct, Seat.BTN);
            tree.Train(1);
            var nodes = tree.Finish().Spots.ToDictionary(n => n.Id);
            Near(nodes["BTN-BB-r"].Facing, stack == 100 ? 13 : 11, 1e-10, "Direct BB size by depth");
            Near(nodes["BTN-SB-r"].Facing, 10.5, 1e-10, "SB keeps its own multiplier");
            if (stack == 100)
            {
                Near(nodes["BTN-BB-r-r"].Facing, 27, 1e-10, "BTN vs BB 4-bet");
                Near(nodes["BTN-SB-r-r"].Facing, 23.6, 1e-10, "BTN vs SB 4-bet");
            }
            else if (stack == 20)
                That(nodes["BTN-BB-r"].Choices.Select(a => a.Move).SequenceEqual([Move.Fold, Move.Call, Move.Jam]),
                    "Do not offer an oversized or duplicate 4-bet");
            else Near(nodes["BTN-BB-r-r"].Facing, 24.8, 1e-10, "Other depths use multipliers");
        }
        var sb = new Preflop(eq, rules, direct with { SbIsolation = 4 }, Seat.SB);
        sb.Train(1);
        var blind = sb.Finish().Spots.ToDictionary(n => n.Id);
        Near(blind["SB-BB-r"].Facing, 10, 1e-10, "BB in position vs SB open");
        Near(blind["SB-BB-l-r-r"].Facing, 16.8, 1e-10, "Limp reraise is a separate line");
        foreach (Seat seat in new[] { Seat.BTN, Seat.SB, Seat.UTG })
        {
            var tree = new Preflop(eq, rules, Sizes, seat);
            tree.Train(350);
            var result = tree.Finish();
            Console.WriteLine($"Checkdown baseline {seat} {result.OpenRate:P3} gain={result.Gain:F7}bb, {result.Spots.Count} decisions");
            That(result.Gain >= -1e-10 && result.Gain < .005, "Reasonable gain");
            var spots = result.Spots.ToDictionary(n => n.Id);
            foreach (var n in result.Spots)
            {
                foreach (var c in n.Choices)
                {
                    if (c.Next != null) That(spots.ContainsKey(c.Next), "Missing child");
                    if (c.Move is Move.FourBet or Move.ThreeBet) That(c.To >= n.Facing * 2 - n.Paid, "Min raise");
                }
                for (int i = 0; i < Classes; ++i)
                {
                    Near(n.Mix.Sum(freq => freq[i]), 1, 1e-10, "Probabilities");
                    That(n.Reach[i] >= 0 && n.Reach[i] <= n.OwnReach[i] + 1e-10, "Reach");
                    That(n.Ev.All(e => double.IsFinite(e[i])), "Finite EV");
                    Near(n.Ev[0][i], 0, 1e-12, "Fold baseline");
                }
            }
            var bb = spots[seat + "-BB"];
            int call = Array.FindIndex(bb.Choices, c => c.Move == Move.Call);
            That(call > 0, "BB call");
            double[] prior = result.Spots[0].Mix[1].ToArray();
            for (Seat d = seat + 1; d < Seat.BB; d++)
            {
                var response = spots[$"{seat}-{d}"];
                That(response.Choices.All(a => a.Move != Move.Call), "Cold calls excluded");
                for (int h = 0; h < Classes; ++h)
                {
                    double fold = 0;
                    for (int v = 0; v < Classes; ++v) fold += eq.Given[h * Classes + v] * response.Mix[0][v];
                    prior[h] *= fold;
                }
            }
            double pot = bb.Pot + bb.Facing - 1;
            foreach (int h in new[] { 0, 17, 65, 168 })
            {
                double facing = 0, value = 0;
                for (int v = 0; v < Classes; ++v)
                {
                    int k = h * Classes + v;
                    double w = eq.Given[k] * prior[v];
                    facing += w;
                    value += w * eq.Share[k] * (pot - rules.Fee(pot));
                }
                Near(bb.Reach[h], facing, 1e-11, "Defender reach with preceding folds");
                Near(bb.Ev[call][h], value / facing - (bb.Facing - 1), 1e-10, "BB checkdown EV");
                Near(bb.BestContinuation[call][h], bb.Ev[call][h], 1e-10, "Call ends preflop");
                // After BB 3-bets, BB acts again only against a 4-bet or shove.
                // Price that extra choice by hand, conditioning on opener's cards.
                var reply = spots[bb.Id + "-r"];
                double extra = 0;
                for (int a = 0; a < reply.Choices.Length; ++a)
                {
                    if (reply.Choices[a].Next is not { } id) continue;
                    var next = spots[id];
                    double chance = 0, avg = 0;
                    for (int v = 0; v < Classes; v++)
                        chance += eq.Given[h * Classes + v] * prior[v] * reply.Mix[a][v];
                    for (int i = 0; i < next.Choices.Length; i++) avg += next.Mix[i][h] * next.Ev[i][h];
                    extra += chance / facing * (next.Ev.Max(row => row[h]) - avg);
                }
                int raise = Array.FindIndex(bb.Choices, c => c.Move == Move.ThreeBet);
                Near(bb.BestContinuation[raise][h] - bb.Ev[raise][h], extra, 1e-10, "3-bet continuation EV");
            }
            That(result.Spots[0].Mix[1][0] > .99, "AA opens");
        }
    }

    private static void CheckLimp(Equity eq, Rules rules)
    {
        var tree = new Preflop(eq, rules, Sizes with { SbIsolation = 4 }, Seat.SB);
        tree.Train(400);
        var result = tree.Finish();
        var spots = result.Spots.ToDictionary(n => n.Id);
        var sb = spots["SB"];
        var bb = spots["SB-BB-l"];
        var iso = spots["SB-BB-l-r"];
        That(bb.Choices.Select(a => a.Move).SequenceEqual([Move.Check, Move.Iso, Move.Jam]), "BB can check a limp");
        That(bb.Actor == Seat.BB && bb.Paid == 1 && bb.Pot == 2 && iso.Actor == Seat.SB &&
            iso.Paid == 1 && iso.Facing == 4 && iso.Pot == 5, "Limp and isolation accounting");
        Near(iso.Choices.Single(c => c.Move == Move.ThreeBet).To, 16.8, 1e-10, "OOP limp reraise");
        int limp = Array.FindIndex(sb.Choices, a => a.Move == Move.Limp);
        Near(Mean(bb.Reach), Mean(sb.Mix[limp]), 1e-10, "BB faces exactly the limp range");
        foreach (int h in new[] { 0, 23, 168 })
        {
            double gross = 0;
            for (int v = 0; v < Classes; ++v)
            {
                int k = h * Classes + v;
                gross += eq.Given[k] * sb.Mix[limp][v] * eq.Share[k] * (2 - rules.Fee(2));
            }
            Near(bb.Ev[0][h], gross / bb.Reach[h], 1e-10, "Check EV includes the sunk blind");
            Near(iso.OwnReach[h], sb.Mix[limp][h], 1e-10, "SB previously limped");
        }
        Console.WriteLine($"SB checkdown limp {Mean(sb.Mix[limp]):P2}, gain={result.Gain:F6}bb");
        That(result.Gain >= -1e-10 && result.Gain < .005, "SB gain with limp");
    }

    private static double Mean(double[] p) => Enumerable.Range(0, Classes).Sum(i => p[i] * Combos(i)) / Pairs;
}
