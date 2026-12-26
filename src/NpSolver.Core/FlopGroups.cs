namespace NpSolver;

using static Cards;

public enum FlopSignal { High, Distribution }

// Build one label per *public* flop. Look at all legal hands on that
// board, regardless of who will enter the pot or which cards are dealt.
// The square-root histogram keeps rare, strong outcomes visible.
internal static class FlopGroups
{
    public static int[] Cluster(Strength.Table data, int flops, int groups, long[]? reference,
        Action<string> log, CancellationToken cancel)
    {
        const int boards = 22100;
        var points = new double[boards][];
        var counts = new long[flops];
        var mean = new double[flops];
        for (int a = 2; a < 52; ++a)
        for (int b = 1; b < a; ++b)
        for (int c = 0; c < b; ++c)
        {
            int row = BoardOrbits.FlopRow(a, b, c);
            ulong mask = (1UL << a) | (1UL << b) | (1UL << c);
            Array.Clear(counts);
            long total = 0;
            for (int i = 0; i < Pairs; ++i)
            {
                if ((All[i].Mask & mask) != 0) continue;
                long w = reference?[i] ?? 1;
                counts[data.FlopClass[row + i]] += w;
                total += w;
            }
            var vector = points[row / Pairs] = new double[flops];
            for (int i = 0; i < flops; ++i)
            {
                vector[i] = Math.Sqrt((double)counts[i] / total);
                mean[i] += vector[i] / boards;
            }
        }
        double Distance(double[] x, double[] y)
        {
            double d = 0;
            for (int i = 0; i < flops; ++i)
            {
                double p = x[i] - y[i];
                d += p * p;
            }
            return d;
        }

        // All 22,100 combinations have equal weight. Start at the board
        // nearest the mean, then include the worst represented board.
        var centers = new List<double[]>();
        var distance = Enumerable.Repeat(double.PositiveInfinity, boards).ToArray();
        int next = Enumerable.Range(0, boards).MinBy(j => Distance(points[j], mean));
        for (int k = 0; k < groups; ++k)
        {
            double[] center = points[next].ToArray();
            centers.Add(center);
            for (int j = 0; j < boards; ++j)
                distance[j] = Math.Min(distance[j], Distance(points[j], center));
            next = Array.IndexOf(distance, distance.Max());
        }
        var ids = Enumerable.Repeat(-1, boards).ToArray();
        var population = new int[groups];
        for (int pass = 0; pass < 80; ++pass)
        {
            cancel.ThrowIfCancellationRequested();
            Array.Clear(population);
            bool changed = false;
            for (int j = 0; j < boards; ++j)
            {
                int best = 0;
                double min = Distance(points[j], centers[0]);
                for (int k = 1; k < groups; ++k)
                {
                    double d = Distance(points[j], centers[k]);
                    if (d < min) { min = d; best = k; }
                }
                changed |= ids[j] != best;
                ids[j] = best;
                ++population[best];
            }
            if (!changed) break;
            if (population.Contains(0)) throw new InvalidOperationException("Empty public flop group.");
            foreach (var center in centers) Array.Clear(center);
            for (int j = 0; j < boards; ++j)
            for (int i = 0; i < flops; ++i)
                centers[ids[j]][i] += points[j][i];
            for (int k = 0; k < groups; ++k)
            for (int i = 0; i < flops; ++i)
                centers[k][i] /= population[k];
        }

        // The sampled table uses representatives of suit orbits. A label
        // that depended on suit names would silently bias that sampling.
        foreach (var p in BoardOrbits.SuitPermutations())
        for (int a = 2; a < 52; ++a)
        for (int b = 1; b < a; ++b)
        for (int c = 0; c < b; ++c)
            if (ids[BoardOrbits.FlopRow(a, b, c) / Pairs] != ids[BoardOrbits.FlopRow(p[a], p[b], p[c]) / Pairs])
                throw new InvalidOperationException("Public flop groups must be invariant under suit permutations.");
        log("Flop distribution groups (of 22,100): " + string.Join(", ", population));
        return ids;
    }
}
