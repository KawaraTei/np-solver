using NpSolver;
using static NpSolver.Cards;
using static Check;

internal static class TurnChecks
{
    public static void Run(Equity eq, string basicCache, string turnCache)
    {
        var basic = Runouts.Load(basicCache, eq);
        var turns = Runouts.Load(turnCache, eq);
        That(basic.Turns == 1 && turns.Turns > 1 && basic.Flops == turns.Flops &&
            basic.Samples == turns.Samples && turns.Samples % 2 == 0 && basic.Seed == turns.Seed,
            "Use matching caches with an even number of draws");
        // For even sample counts the player cards, flops and river boards are
        // identical. Forgetting the turn should undo the split in both directions.
        int Collapse(int s) => s / (turns.Turns * Runouts.Rivers) * Runouts.Rivers + s % Runouts.Rivers;
        double worst = 0;
        foreach (var (h, v) in new[] { ("AA", "KK"), ("99", "99"), ("A6o", "Q2s"), ("A5s", "K8o"), ("76s", "T9o") })
        {
            int i = Array.IndexOf(Names, h), j = Array.IndexOf(Names, v);
            int k = Math.Min(i, j) * Classes + Math.Max(i, j);
            var wins = new double[basic.States * basic.States];
            var losses = new double[wins.Length];
            foreach (var p in turns.Distributions[k])
            {
                int n = Collapse(p.Index / turns.States) * basic.States + Collapse(p.Index % turns.States);
                wins[n] += p.Win;
                losses[n] += p.Loss;
            }
            foreach (var p in basic.Distributions[k])
            {
                wins[p.Index] -= p.Win;
                losses[p.Index] -= p.Loss;
            }
            worst = Math.Max(worst, wins.Sum(Math.Abs) + losses.Sum(Math.Abs));
        }
        That(worst < 1e-6, "Turn marginal changed the two-street distribution");
        var oop = new double[Classes];
        var ip = new double[Classes];
        oop[Array.IndexOf(Names, "Q2s")] = 1;
        ip[Array.IndexOf(Names, "A6o")] = 1;
        var joint = new Joint(turns, eq, oop, ip);
        That(joint.Streets.Length == 3 && joint.Streets[1].Size == turns.Flops * turns.Turns, "Remember turn");
        foreach (var street in joint.Streets)
        {
            Near(street.Mass[0].Sum(), 1, 1e-6, "Chance mass");
            Near(street.Win[0].Sum() + street.Win[1].Sum(), 1, 1e-6, "Shares sum to one");
        }
        var (_, gain) = new Postflop(joint, new Rules(100, .05, 4), 5.5, 97.5).Solve(8);
        That(double.IsFinite(gain) && gain >= 0, "Three-street traversal");
        Console.WriteLine($"Turn marginal L1 at most {worst:E3}; 3-street traversal and export OK.");
    }
}
