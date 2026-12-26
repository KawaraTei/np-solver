using NpSolver;
using static Check;
using static NpSolver.Cards;

internal static class ThreeChecks
{
    public static void Run(Equity eq, string cache)
    {
        var table = ThreeWayChance.Load(cache, eq);
        long total = table.Deals.Sum(x => (long)x);
        That(total == 1326L * 1225 * 1128, "Three players draw without replacement");
        int aa = Array.IndexOf(Names, "AA"), kk = Array.IndexOf(Names, "KK");
        That(table.Deals[ThreeWayChance.At(aa, aa, aa)] == 0, "Six aces impossible");
        That(table.Deals[ThreeWayChance.At(aa, kk, kk)] == 6 * 6, "All kings in play");
        int k = ThreeWayChance.At(aa, kk, kk);
        That(table.Pair[k] > eq.Share[aa * Classes + kk] + .07, "Dead kings affect HU equity");

        // Independently enumerate all boards for one fixed hand against every
        // pair of pocket kings. This exercises ties and the folded-hand effect.
        var first = All.First(h => h.Id == aa);
        long count = 0, part = 0, pair = 0;
        foreach (var second in All.Where(h => h.Id == kk))
        {
            var third = All.Single(h => h.Id == kk && (h.Mask & second.Mask) == 0);
            ulong hole = first.Mask | second.Mask | third.Mask;
            ulong[] deck = Enumerable.Range(0, 52).Select(i => 1UL << i).Where(c => (hole & c) == 0).ToArray();
            for (int a = 4; a < deck.Length; a++)
            for (int b = 3; b < a; b++)
            for (int c = 2; c < b; c++)
            for (int d = 1; d < c; d++)
            for (int e = 0; e < d; e++)
            {
                ulong board = deck[a] | deck[b] | deck[c] | deck[d] | deck[e];
                int x = HandRank.Evaluate(board | first.Mask);
                int y = HandRank.Evaluate(board | second.Mask);
                int z = HandRank.Evaluate(board | third.Mask);
                count++;
                if (x >= y && x >= z) part += 6 / (1 + (x == y ? 1 : 0) + (x == z ? 1 : 0));
                pair += x > y ? 2 : x == y ? 1 : 0;
            }
        }
        That(count == 6 * 1_370_754L, "C(46,5) boards per deal");
        double three = part / (6.0 * count), two = pair / (2.0 * count);
        Console.WriteLine($"AA vs KK vs KK: sample={table.Share[k]:P4} exact={three:P4}, one KK folds: sample={table.Pair[k]:P4} exact={two:P4}");
        Near(table.Share[k], three, 2.5 / Math.Sqrt(table.Samples), "Three-way showdown");
        Near(table.Pair[k], two, 2.5 / Math.Sqrt(table.Samples), "HU showdown with folded hand");
    }
}
