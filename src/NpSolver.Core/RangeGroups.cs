namespace NpSolver;

using static Cards;
using static Runouts;

internal sealed partial class RangeBuckets
{
    private sealed class State(int original)
    {
        public readonly double[] Distribution = new double[Rivers];
        public int Group = original;
        public double Mass, Weight;

        public void Add(int rank, double probability)
        {
            Distribution[rank] += probability;
            Mass += probability;
        }

        public void Normalize(double reach)
        {
            Weight = Mass * reach;
            if (Mass == 0) return;
            double cumulative = 0;
            for (int i = 0; i < Rivers; ++i)
                Distribution[i] = (cumulative += Distribution[i]) / Mass;
        }

        // Squared distance between cumulative distributions on eight ranks.
        public double Distance(double[] center)
        {
            double d = 0;
            for (int i = 0; i < Rivers - 1; ++i)
            {
                double gap = Distribution[i] - center[i];
                d += gap * gap;
            }
            return d;
        }
    }

    private static void GroupEarlier(Runouts data, Shares[] table, int[] shifts, double[] own, CancellationToken cancel)
    {
        int turns = data.Turns, flops = data.Flops, total = Classes * data.PublicFlops * flops;
        var first = Enumerable.Range(0, total).Select(i => new State(i % flops)).ToArray();
        var second = Enumerable.Range(0, total * turns).Select(i => new State(i % turns)).ToArray();
        int width = data.States;
        // A private observation includes the hand, public flop group, private
        // flop and turn. Marginalize over ALL future river observations before
        // assigning either earlier rank, including any public river signal.
        int Turn(int i) => i / (width * data.RiverBlocks) * (flops * turns) + i % width / Rivers;
        for (int i = 0; i < table.Length; ++i)
        {
            if (table[i].Total == 0) continue;
            int j = Turn(i);
            int rank = i % Rivers + shifts[i];
            first[j / turns].Add(rank, table[i].Total);
            second[j].Add(rank, table[i].Total);
        }
        for (int g = 0; g < data.PublicFlops; ++g)
        {
            cancel.ThrowIfCancellationRequested();
            var ids = new List<State>();
            for (int h = 0; h < Classes; ++h)
            for (int f = 0; f < flops; ++f)
            {
                var s = first[(h * data.PublicFlops + g) * flops + f];
                s.Normalize(own[h]);
                if (s.Mass > 0) ids.Add(s);
            }
            Partition(ids, flops);
            if (turns == 1) continue;
            // Only compare turn distributions within the new remembered flop.
            var children = Enumerable.Range(0, flops).Select(_ => new List<State>()).ToArray();
            for (int h = 0; h < Classes; ++h)
            for (int f = 0; f < flops; ++f)
            {
                int j = (h * data.PublicFlops + g) * flops + f;
                for (int t = 0; t < turns; ++t)
                {
                    var s = second[j * turns + t];
                    s.Normalize(own[h]);
                    if (s.Mass > 0) children[first[j].Group].Add(s);
                }
            }
            foreach (var list in children) Partition(list, turns);
        }
        for (int i = 0; i < table.Length; ++i)
        {
            int j = Turn(i);
            int group = first[j / turns].Group * turns + second[j].Group;
            shifts[i] += group * Rivers - i % width / Rivers * Rivers;
        }
    }

    // Seed with the most probable state, then the largest weighted residual.
    // Off-policy hands use the resulting partition without moving the centers.
    private static void Partition(List<State> list, int count)
    {
        if (list.Count == 0) return;
        var distance = new double[list.Count];
        Array.Fill(distance, 1);
        var centers = new List<double[]>();
        while (centers.Count < count)
        {
            int next = 0;
            double largest = 0;
            for (int i = 0; i < list.Count; ++i)
            {
                double score = distance[i] * list[i].Weight;
                if (score > largest) { next = i; largest = score; }
            }
            if (largest == 0) break;
            double[] center = list[next].Distribution.ToArray();
            centers.Add(center);
            if (centers.Count == 1) Array.Fill(distance, double.PositiveInfinity);
            for (int i = 0; i < list.Count; ++i)
                distance[i] = Math.Min(distance[i], list[i].Distance(center));
        }
        if (centers.Count == 0) return;
        var means = centers.Select(_ => new double[Rivers]).ToArray();
        var weights = new double[centers.Count];
        for (int it = 0; it < 20; ++it)
        {
            Array.Clear(weights);
            foreach (var mean in means) Array.Clear(mean);
            bool changed = false;
            foreach (var s in list)
            {
                int best = 0;
                double min = double.PositiveInfinity;
                for (int k = 0; k < centers.Count; ++k)
                {
                    double d = s.Distance(centers[k]);
                    if (d < min) { best = k; min = d; }
                }
                changed |= best != s.Group;
                s.Group = best;
                weights[best] += s.Weight;
                for (int i = 0; i < Rivers - 1; ++i) means[best][i] += s.Weight * s.Distribution[i];
            }
            if (!changed && it > 0) break;
            for (int k = 0; k < centers.Count; ++k)
                if (weights[k] > 0)
                    for (int i = 0; i < Rivers - 1; ++i) centers[k][i] = means[k][i] / weights[k];
        }
    }
}
