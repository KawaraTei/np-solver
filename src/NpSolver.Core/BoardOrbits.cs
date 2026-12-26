using System.Numerics;

namespace NpSolver;

public static class BoardOrbits
{
    // Sort the four 13-bit suit masks. A board in a suit orbit has one representative.
    public static IEnumerable<(ulong Mask, int Weight)> Five()
    {
        for (int a = 0; a < 48; a++)
        for (int b = a + 1; b < 49; b++)
        for (int c = b + 1; c < 50; c++)
        for (int d = c + 1; d < 51; d++)
        for (int e = d + 1; e < 52; e++)
        {
            ulong mask = (1UL << a) | (1UL << b) | (1UL << c) | (1UL << d) | (1UL << e);
            int s = (int)mask & 8191, h = (int)(mask >> 13) & 8191;
            int x = (int)(mask >> 26) & 8191, y = (int)(mask >> 39);
            if (s < h || h < x || x < y) continue;
            int weight = s == x || h == y ? 4 : s == h && x == y ? 6 : s == h || h == x || x == y ? 12 : 24;
            yield return (mask, weight);
        }
    }

    internal static int FlopRow(int a, int b, int c)
    {
        if (b > a) (a, b) = (b, a);
        if (c > a) (a, c) = (c, a);
        if (c > b) (b, c) = (c, b);
        return (a * (a - 1) * (a - 2) / 6 + b * (b - 1) / 2 + c) * Cards.Pairs;
    }

    internal static int[] FlopRows(ulong board)
    {
        Span<int> cards = stackalloc int[5];
        for (int j = 0; j < 5; j++, board &= board - 1) cards[j] = BitOperations.TrailingZeroCount(board);
        var result = new int[10];
        int k = 0;
        for (int a = 2; a < 5; a++)
        for (int b = 1; b < a; b++)
        for (int c = 0; c < b; c++)
            result[k++] = FlopRow(cards[a], cards[b], cards[c]);
        return result;
    }

    internal static int[][] SuitPermutations()
    {
        List<int[]> maps = [];
        for (int a = 0; a < 4; a++)
        for (int b = 0; b < 4; b++)
        for (int c = 0; c < 4; c++)
        for (int d = 0; d < 4; d++)
        {
            int[] order = [a, b, c, d];
            if (order.Distinct().Count() != 4) continue;
            maps.Add(Enumerable.Range(0, 52).Select(x => order[x / 13] * 13 + x % 13).ToArray());
        }
        return maps.ToArray();
    }

    // Collapse equivalent (flop, private holding) states under every suit permutation,
    // including permutations that leave all three flop cards unchanged.
    internal static (int[] Keys, int Count) FlopKeys()
    {
        var maps = SuitPermutations();
        int[] keys = new int[22100 * Cards.Pairs];
        int next = 1;
        for (int a = 2; a < 52; a++)
        for (int b = 1; b < a; b++)
        for (int c = 0; c < b; c++)
        {
            int row = FlopRow(a, b, c);
            ulong flop = (1UL << a) | (1UL << b) | (1UL << c);
            for (int i = 0; i < Cards.All.Length; ++i)
            {
                var h = Cards.All[i];
                if (keys[row + i] != 0 || (h.Mask & flop) != 0) continue;
                foreach (var m in maps)
                {
                    int u = m[h.A], v = m[h.B];
                    if (v > u) (u, v) = (v, u);
                    keys[FlopRow(m[a], m[b], m[c]) + u * (u - 1) / 2 + v] = next;
                }
                ++next;
            }
        }
        return (keys, next);
    }
}
