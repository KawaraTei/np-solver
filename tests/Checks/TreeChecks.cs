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
            }
            That(result.Spots[0].Mix[1][0] > .99, "AA opens");
        }
    }

    private static double Mean(double[] p) => Enumerable.Range(0, Classes).Sum(i => p[i] * Combos(i)) / Pairs;
}
