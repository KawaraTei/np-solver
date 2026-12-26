using System.Numerics;

namespace NpSolver;

using static Cards;

// Training features are functions only of the four public cards and the
// player's hand. A single byte indexes a quantized mean and standard deviation
// over 46 legal rivers. Cluster separately inside each remembered flop group.
internal sealed class TurnBuckets
{
    private readonly byte[] features = new byte[270725 * Pairs];
    private readonly byte[] groups;
    private readonly int[] rows;

    private TurnBuckets(int boards, int flops)
    {
        rows = new int[boards * 20];
        groups = new byte[flops * 256];
    }

    public int Row(int board, int flop, int turn) => rows[20 * board + 2 * flop + turn];
    public int State(int row, int hand, int flop) => groups[(flop << 8) + features[row + hand]];

    private static int RowIndex(ulong mask)
    {
        int a = BitOperations.TrailingZeroCount(mask);
        int b = BitOperations.TrailingZeroCount(mask &= mask - 1);
        int c = BitOperations.TrailingZeroCount(mask &= mask - 1);
        int d = BitOperations.TrailingZeroCount(mask & (mask - 1));
        return (a + b * (b - 1) / 2 + c * (c - 1) * (c - 2) / 6 +
            d * (d - 1) * (d - 2) * (d - 3) / 24) * Pairs;
    }

    private static int[] BoardCards(ulong mask)
    {
        var cards = new int[BitOperations.PopCount(mask)];
        for (int i = 0; i < cards.Length; ++i, mask &= mask - 1)
            cards[i] = BitOperations.TrailingZeroCount(mask);
        return cards;
    }

    // Same subset order as BoardOrbits.FlopRows. The two remaining cards can
    // appear in either order. Both players must see the same turn.
    private void Index(int board, ulong mask)
    {
        var cards = BoardCards(mask);
        int pos = 20 * board;
        for (int a = 2; a < 5; a++)
        for (int b = 1; b < a; b++)
        for (int c = 0; c < b; c++)
        for (int i = 0; i < 5; i++)
            if (i != a && i != b && i != c)
                rows[pos++] = RowIndex(mask ^ (1UL << cards[i]));
    }

    private static IEnumerable<ulong> Canonical()
    {
        for (int a = 3; a < 52; a++)
        for (int b = 2; b < a; b++)
        for (int c = 1; c < b; c++)
        for (int d = 0; d < c; d++)
        {
            ulong mask = (1UL << a) | (1UL << b) | (1UL << c) | (1UL << d);
            int s = (int)mask & 8191, h = (int)(mask >> 13) & 8191;
            int x = (int)(mask >> 26) & 8191, y = (int)(mask >> 39);
            if (s >= h && h >= x && x >= y) yield return mask;
        }
    }

    private sealed class Scratch(int flops)
    {
        public readonly int[] Histogram = new int[flops * 256];
        public readonly ulong[] Sorted = new ulong[1081];
        public readonly int[] Strengths = new int[Pairs], Sum = new int[Pairs], Square = new int[Pairs];
        public readonly byte[] Bins = new byte[Pairs];
        public readonly ushort[] Ignore = new ushort[Pairs];
        public readonly HashSet<int> Written = [];
    }

    public static TurnBuckets Build(Strength.Table data, int flops, int splits, ParallelOptions options, Action<string> log,
        long[]? reference = null)
    {
        var table = new TurnBuckets(data.Boards.Length, flops);
        var turns = Canonical().ToArray();
        log($"Computing {turns.Length:N0} turn boards, 46 rivers per legal hand");
        for (int b = 0; b < data.Boards.Length; b++) table.Index(b, data.Boards[b].Mask);
        var maps = BoardOrbits.SuitPermutations().Select(m =>
        {
            var held = All.Select(h =>
            {
                int x = m[h.A], y = m[h.B];
                if (x < y) (x, y) = (y, x);
                return x * (x - 1) / 2 + y;
            }).ToArray();
            return (m, held);
        }).ToArray();
        var histogram = new int[flops * 256];
        Parallel.For(0, options.MaxDegreeOfParallelism, options, worker =>
        {
            var t = new Scratch(flops);
            for (int b = worker; b < turns.Length; b += options.MaxDegreeOfParallelism)
            {
                options.CancellationToken.ThrowIfCancellationRequested();
                ulong board = turns[b];
                Array.Clear(t.Sum);
                Array.Clear(t.Square);
                for (int r = 0; r < 52; r++)
                {
                    ulong river = board | (1UL << r);
                    if (board == river) continue;
                    Strength.Rank(new(river, 1, [], t.Ignore), t.Sorted, t.Strengths, reference);
                    foreach (ulong entry in t.Sorted)
                    {
                        int i = (ushort)entry, score = t.Strengths[i];
                        t.Sum[i] += score;
                        t.Square[i] += score * score;
                    }
                }
                for (int i = 0; i < Pairs; i++)
                {
                    double mean = t.Sum[i] / 46.0;
                    double sd = Math.Sqrt(Math.Max(0, t.Square[i] / 46.0 - mean * mean));
                    int x = Math.Min(31, (int)(mean * 32 / 1980));
                    int y = Math.Min(7, (int)(sd * 8 / 990));
                    t.Bins[i] = (byte)(x * 8 + y);
                }
                var cards = BoardCards(board);
                t.Written.Clear();
                foreach (var (m, held) in maps)
                {
                    ulong key = 0;
                    foreach (int card in cards) key |= 1UL << m[card];
                    int row = RowIndex(key);
                    if (!t.Written.Add(row)) continue;
                    for (int i = 0; i < Pairs; i++) table.features[row + held[i]] = t.Bins[i];
                }
                for (int missing = 0; missing < 4; missing++)
                {
                    int row = BoardOrbits.FlopRow(cards[(missing + 1) % 4], cards[(missing + 2) % 4], cards[(missing + 3) % 4]);
                    for (int i = 0; i < Pairs; i++)
                        if ((All[i].Mask & board) == 0)
                            t.Histogram[256 * data.FlopClass[row + i] + t.Bins[i]] += t.Written.Count;
                }
            }
            lock (histogram)
                for (int i = 0; i < histogram.Length; i++) histogram[i] += t.Histogram[i];
        });
        if (histogram.Sum(x => (long)x) != 270725L * 1128 * 4)
            throw new InvalidDataException("Turn orbits do not cover all board/holding pairs.");
        for (int f = 0; f < flops; ++f)
            Cluster(histogram.AsSpan(256 * f, 256), table.groups.AsSpan(256 * f, 256), splits);
        return table;
    }

    // Deterministic weighted k-means. Use the most common feature first,
    // then split off the bin contributing the largest remaining error.
    private static void Cluster(ReadOnlySpan<int> mass, Span<byte> groups, int k)
    {
        var x = new double[k];
        var y = new double[k];
        var weight = new long[k];
        var sx = new double[k];
        var sy = new double[k];
        for (int count = 1; count <= k; count++)
        {
            double worst = -1;
            for (int i = 0; i < mass.Length; i++)
            {
                int j = groups[i];
                double dx = (i >> 3) - x[j], dy = 2 * (i & 7) - y[j];
                double value = mass[i] * (count == 1 ? 1 : dx * dx + dy * dy);
                if (value <= worst) continue;
                worst = value;
                x[count - 1] = i >> 3;
                y[count - 1] = 2 * (i & 7);
            }
            for (int iter = 0; iter < 20; iter++)
            {
                Array.Clear(weight);
                Array.Clear(sx);
                Array.Clear(sy);
                for (int i = 0; i < mass.Length; i++)
                {
                    int best = 0;
                    double dist = double.MaxValue;
                    for (int j = 0; j < count; j++)
                    {
                        double dx = (i >> 3) - x[j], dy = 2 * (i & 7) - y[j];
                        double d = dx * dx + dy * dy;
                        if (d < dist) { dist = d; best = j; }
                    }
                    groups[i] = (byte)best;
                    weight[best] += mass[i];
                    sx[best] += (i >> 3) * (double)mass[i];
                    sy[best] += 2 * (i & 7) * (double)mass[i];
                }
                for (int j = 0; j < count; j++)
                    if (weight[j] > 0) { x[j] = sx[j] / weight[j]; y[j] = sy[j] / weight[j]; }
            }
        }
    }
}
