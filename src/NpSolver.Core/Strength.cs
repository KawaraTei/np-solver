namespace NpSolver;

using static Cards;

// River strength is measured against legal opponent hands. Flop features are its conditional
// mean and standard deviation over all two-card completions. The two statistics keep
// draws apart from made hands with similar average equity.
internal static class Strength
{
    internal readonly record struct Board(ulong Mask, int Weight, int[] Flops, ushort[] Scores);
    internal sealed record Table(Board[] Boards, byte[] FlopClass);
    private struct Moments
    {
        public int Weight, Sum;
        public long Square;

        public void Add(int s, int w)
        {
            Weight += w;
            Sum += s * w;
            Square += (long)s * s * w;
        }
    }

    // Draw n starting hands independently and keep the highest equity vs random.
    // For a class spanning ranks [a,b), P(max in class) = (b^n-a^n)/Pairs^n.
    // Divide by b-a to get the mass per combo. Condition on blockers in Rank.
    internal static long[] BestOf(Equity eq, int draws)
    {
        if (draws is < 1 or > Runouts.MaxDraws) throw new ArgumentOutOfRangeException(nameof(draws));
        var equity = new double[Classes];
        for (int h = 0; h < Classes; ++h)
        for (int v = 0; v < Classes; ++v)
        {
            int k = h * Classes + v;
            equity[h] += eq.Given[k] * eq.Share[k];
        }
        var weights = new long[Classes];
        // Scale to Pairs³ to keep the three-draw distribution exact. Compute
        // these 169 weights once with integer arithmetic, then use long in Rank.
        var scale = (long)Pairs * Pairs * Pairs;
        var denominator = System.Numerics.BigInteger.Pow(Pairs, draws);
        int a = 0;
        foreach (int h in Enumerable.Range(0, Classes).OrderBy(i => equity[i]))
        {
            int b = a + Combos(h);
            var mass = System.Numerics.BigInteger.Pow(b, draws) - System.Numerics.BigInteger.Pow(a, draws);
            var divisor = denominator * (b - a);
            weights[h] = Math.Max(1, (long)((mass * scale + divisor / 2) / divisor));
            a = b;
        }
        return All.Select(hand => weights[hand.Id]).ToArray();
    }

    internal static Table Build(int buckets, int threads, Action<string> log, CancellationToken cancel,
        long[]? reference = null)
    {
        var (keys, count) = BoardOrbits.FlopKeys();
        log($"{count - 1:N0} distinct private flop states");
        var inputs = BoardOrbits.Five().ToArray();
        var boards = new Board[inputs.Length];
        var moments = new Moments[count];
        var options = new ParallelOptions { MaxDegreeOfParallelism = threads, CancellationToken = cancel };
        Parallel.For(0, threads, options, worker =>
        {
            var local = new Moments[count];
            var sorted = new ulong[1081];
            var strength = new int[Pairs];
            for (int n = worker; n < inputs.Length; n += threads)
            {
                if ((n & 255) == 0) cancel.ThrowIfCancellationRequested();
                var (mask, w) = inputs[n];
                var board = new Board(mask, w, BoardOrbits.FlopRows(mask), new ushort[Pairs]);
                Rank(board, sorted, strength, reference);
                boards[n] = board;
                foreach (int row in board.Flops)
                    foreach (ulong item in sorted)
                    {
                        int i = (ushort)item;
                        local[keys[row + i]].Add(strength[i], w);
                    }
            }
            lock (moments)
            {
                for (int i = 1; i < count; ++i)
                {
                    moments[i].Weight += local[i].Weight;
                    moments[i].Sum += local[i].Sum;
                    moments[i].Square += local[i].Square;
                }
            }
        });
        long expected = 2598960L * 1081 * 10;
        if (moments.Sum(m => (long)m.Weight) != expected) throw new InvalidDataException("Flop state count.");
        log("All boards ranked, clustering strength and potential");
        byte[] centers = Cluster(moments, buckets);
        var flopClass = new byte[keys.Length];
        for (int i = 0; i < keys.Length; ++i) flopClass[i] = centers[keys[i]];
        return new(boards, flopClass);
    }

    // Eight river intervals, finer for high percentiles. Out of C(45,2)=990 opposing hands,
    // a win counts twice, a tie once. The high bits store ordinal rank, not the percentile.
    internal static int River(int score) => score switch
    {
        < 396 => 0, < 792 => 1, < 1089 => 2, < 1386 => 3,
        < 1584 => 4, < 1782 => 5, < 1921 => 6, _ => 7
    };

    internal static void Rank(Board board, ulong[] sorted, int[] strength, long[]? reference = null)
    {
        int count = 0;
        for (int i = 0; i < All.Length; ++i)
        {
            ulong mask = All[i].Mask;
            if ((board.Mask & mask) != 0) continue;
            sorted[count++] = ((ulong)HandRank.Evaluate(board.Mask | mask) << 16) | (ushort)i;
        }
        Array.Sort(sorted);
        if (reference != null)
        {
            WeightedRank(board, sorted, strength, reference);
            return;
        }
        Span<int> prior = stackalloc int[52];
        Span<int> group = stackalloc int[52];
        prior.Clear();
        for (int start = 0; start < count;)
        {
            group.Clear();
            int end = start;
            do
            {
                var h = All[(ushort)sorted[end++]];
                group[h.A]++;
                group[h.B]++;
            } while (end < count && sorted[start] >> 16 == sorted[end] >> 16);
            for (int j = start; j < end; ++j)
            {
                int i = (ushort)sorted[j];
                var h = All[i];
                int wins = start - prior[h.A] - prior[h.B];
                int ties = end - start + 1 - group[h.A] - group[h.B];
                int score = 2 * wins + ties;
                strength[i] = score;
                board.Scores[i] = (ushort)(((start + 1) << 3) | River(score));
            }
            for (int j = start; j < end; ++j)
            {
                var h = All[(ushort)sorted[j]];
                prior[h.A]++;
                prior[h.B]++;
            }
            start = end;
        }
    }

    private static void WeightedRank(Board board, ulong[] sorted, int[] strength, long[] reference)
    {
        Span<long> blockers = stackalloc long[52], weaker = stackalloc long[52], tied = stackalloc long[52];
        blockers.Clear();
        weaker.Clear();
        long total = 0, prior = 0;
        foreach (ulong entry in sorted)
        {
            int i = (ushort)entry;
            var h = All[i];
            total += reference[i];
            blockers[h.A] += reference[i];
            blockers[h.B] += reference[i];
        }
        for (int start = 0; start < sorted.Length;)
        {
            tied.Clear();
            long equal = 0;
            int end = start;
            do
            {
                int i = (ushort)sorted[end++];
                var h = All[i];
                equal += reference[i];
                tied[h.A] += reference[i];
                tied[h.B] += reference[i];
            } while (end < sorted.Length && sorted[start] >> 16 == sorted[end] >> 16);
            for (int j = start; j < end; ++j)
            {
                int i = (ushort)sorted[j];
                var h = All[i];
                long eligible = total - blockers[h.A] - blockers[h.B] + reference[i];
                long wins = prior - weaker[h.A] - weaker[h.B];
                long ties = equal - tied[h.A] - tied[h.B] + reference[i];
                int score = (int)((990 * (2 * wins + ties) + eligible / 2) / eligible);
                strength[i] = score;
                // Preserve the exact ordinal used for actual wins and splits.
                board.Scores[i] = (ushort)(((start + 1) << 3) | River(score));
            }
            for (int j = start; j < end; ++j)
            {
                int i = (ushort)sorted[j];
                var h = All[i];
                weaker[h.A] += reference[i];
                weaker[h.B] += reference[i];
            }
            prior += equal;
            start = end;
        }
    }

    private static byte[] Cluster(Moments[] data, int k)
    {
        var x = new double[data.Length];
        var y = new double[data.Length];
        for (int i = 1; i < data.Length; ++i)
        {
            var m = data[i];
            if (m.Weight == 0 || m.Weight % 1081 != 0) throw new InvalidDataException("Incomplete flop.");
            x[i] = (double)m.Sum / m.Weight;
            y[i] = Math.Sqrt(Math.Max(0, (double)m.Square / m.Weight - x[i] * x[i]));
        }
        var cx = new double[k];
        var cy = new double[k];
        for (int j = 0; j < k; j++)
        {
            cx[j] = (j + .5) * 1980 / k;
            cy[j] = j % 2 == 0 ? 200 : 545;
        }
        var ids = new byte[data.Length];
        for (int iter = 0; iter < 22; ++iter)
        {
            var sx = new double[k];
            var sy = new double[k];
            var weights = new double[k];
            for (int i = 1; i < data.Length; ++i)
            {
                int best = 0;
                double min = double.MaxValue;
                for (int j = 0; j < k; ++j)
                {
                    double dx = x[i] - cx[j], dy = y[i] - cy[j];
                    double distance = dx * dx + dy * dy;
                    if (distance < min) { best = j; min = distance; }
                }
                ids[i] = (byte)best;
                sx[best] += data[i].Sum;
                sy[best] += data[i].Weight * y[i];
                weights[best] += data[i].Weight;
            }
            for (int j = 0; j < k; ++j)
                if (weights[j] > 0)
                {
                    cx[j] = sx[j] / weights[j];
                    cy[j] = sy[j] / weights[j];
                }
        }
        return ids;
    }
}
