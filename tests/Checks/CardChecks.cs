using NpSolver;
using static NpSolver.Cards;
using static Check;

static class CardChecks
{
    public static void Run(Equity eq, bool reference)
    {
        That(All.Length == 1326 && Names.Distinct().Count() == 169, "Hand counts");
        That(eq.Deals.Sum() == 1326 * 1225, "Compatible deals");
        for (int h = 0; h < Classes; h++)
        {
            That(All.Count(x => x.Id == h) == Combos(h), Names[h]);
            Near(eq.Given.AsSpan(h * Classes, Classes).ToArray().Sum(), 1, 1e-12, "Conditional probability");
            for (int v = 0; v < Classes; v++)
                Near(eq.Share[h * Classes + v] + eq.Share[v * Classes + h], 1, 1e-12, "Split pot");
        }

        // An independent five-card evaluator checks both category and kickers.
        var random = new Random(441);
        int[] cards = Enumerable.Range(0, 52).ToArray();
        for (int n = 0; n < 600; n++)
        {
            random.Shuffle(cards);
            var seven = cards[..7];
            int best = 0;
            for (int i = 0; i < 7; i++)
            for (int j = 0; j < i; j++)
                best = Math.Max(best, Five(seven.Where((_, k) => k != i && k != j).ToArray()));
            That(HandRank.Evaluate(seven.Aggregate(0UL, (s, x) => s | 1UL << x)) == best, "Best five of seven");
        }
        string[] examples = ["AcKd8h7s5c4d2h","AcAd8h7s5c4d2h","AcAd8h8s5c4d2h","AcAdAh7s5c4d2h",
            "Ac2d3h4s5c7d8h","AcKc8c7s5c4d2c","AcAdAh7s7c7d2h","AcAdAhAs7c7d2h","Ac2c3c4c5c7d8h"];
        for (int i = 0; i < examples.Length; ++i)
        {
            ulong mask = 0;
            for (int c = 0; c < 14; c += 2)
                mask |= 1UL << ("cdhs".IndexOf(examples[i][c + 1]) * 13 + 12 - Ranks.IndexOf(examples[i][c]));
            That(HandRank.Evaluate(mask) >> 26 == i, examples[i]);
        }
        if (reference)
        {
            CrossCheck(eq, "AA", "KK");
            CrossCheck(eq, "AKs", "QQ");
            CrossCheck(eq, "76o", "A7s");
        }
        Console.WriteLine("Card ranks, blockers and HU equities OK");
    }

    static int Five(int[] cards)
    {
        var groups = cards.GroupBy(c => c % 13).OrderByDescending(g => g.Count()).ThenByDescending(g => g.Key).ToArray();
        int mask = groups.Sum(g => 1 << g.Key);
        bool flush = cards.All(c => c / 13 == cards[0] / 13);
        int straight = groups.Length != 5 ? 0 : mask == 0x100f ? 1 : groups[0].Key - groups[4].Key == 4 ? groups[4].Key + 2 : 0;
        if (straight > 0) return ((flush ? 8 : 4) << 26) | straight;
        if (flush) return (5 << 26) | mask;
        int cat = (groups[0].Count(), groups[1].Count()) switch
        {
            (4, _) => 7, (3, 2) => 6, (3, _) => 3, (2, 2) => 2, (2, _) => 1, _ => 0
        };
        int high = cat == 0 ? 0 : (1 << groups[0].Key) + (cat == 2 ? 1 << groups[1].Key : 0);
        return (cat << 26) | (high << 13) | (mask ^ high);
    }

    static void CrossCheck(Equity eq, string h, string v)
    {
        // Fix hero suits, iterate every compatible villain combo and all C(48,5) boards directly.
        var hero = All.First(c => Names[c.Id] == h);
        int k = hero.Id * Classes + Array.IndexOf(Names, v);
        long wins = 0, losses = 0, ties = 0;
        foreach (var villain in All.Where(c => Names[c.Id] == v && (c.Mask & hero.Mask) == 0))
        {
            var deck = Enumerable.Range(0, 52).Select(i => 1UL << i).Where(m => (m & (hero.Mask | villain.Mask)) == 0).ToArray();
            for (int a = 0; a < 44; a++)
            for (int b = a + 1; b < 45; b++)
            for (int c = b + 1; c < 46; c++)
            for (int d = c + 1; d < 47; d++)
            for (int e = d + 1; e < 48; e++)
            {
                ulong board = deck[a] | deck[b] | deck[c] | deck[d] | deck[e];
                int diff = HandRank.Evaluate(board | hero.Mask) - HandRank.Evaluate(board | villain.Mask);
                if (diff > 0) wins++;
                else if (diff < 0) losses++;
                else ties++;
            }
        }
        That(wins * Combos(hero.Id) == eq.Wins[k], "Direct enumeration " + h + "/" + v);
        Near((wins + 0.5 * ties) / (wins + losses + ties), eq.Share[k], 1e-13, "Direct equity");
        Console.WriteLine($"{h} vs {v}: {eq.Share[k]:P5} ({wins + losses + ties:N0} deals)");
    }
}
