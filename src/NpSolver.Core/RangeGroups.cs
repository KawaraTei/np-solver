namespace NpSolver;

using static Cards;
using static Runouts;

internal sealed partial class RangeBuckets
{
    private sealed class State(int original, int dimensions = Rivers - 1)
    {
        public readonly double[] Distribution = new double[dimensions];
        public int Group = original;
        public double Mass, Weight;

        public void Add(int rank, double probability, ReadOnlySpan<Shares> outcomes)
        {
            // The last value of the CDF would always be 1.
            if (rank < Rivers - 1) Distribution[rank] += probability;
            Mass += probability;
            // At the earlier street we do not know which later private
            // rank either player will observe. Sum over every runout here.
            for (int i = 0; i < outcomes.Length; ++i)
            {
                Distribution[Rivers - 1 + i] += outcomes[i].Won;
                Distribution[2 * Rivers - 1 + i] += outcomes[i].Total - outcomes[i].Won;
            }
        }

        public void Normalize(double reach)
        {
            Weight = Mass * reach;
            if (Mass == 0) return;
            // One CDF over our rank, optionally followed by the joint
            // win / loss mass up to each opponent rank (not conditional).
            void Cumulative(int offset, int count)
            {
                double cumulative = 0;
                for (int i = offset; i < offset + count; ++i)
                    Distribution[i] = (cumulative += Distribution[i]) / Mass;
            }
            Cumulative(0, Rivers - 1);
            if (Distribution.Length == Rivers - 1) return;
            Cumulative(Rivers - 1, Rivers);
            Cumulative(2 * Rivers - 1, Rivers);
        }

        // Squared distance between cumulative distributions on eight ranks.
        public double Distance(double[] center)
        {
            double d = 0;
            for (int i = 0; i < Distribution.Length; ++i)
            {
                double gap = Distribution[i] - center[i];
                d += gap * gap;
            }
            return d;
        }
    }

    private static void GroupEarlier(Runouts data, Shares[] table, int[] shifts, double[] own,
        Shares[] ranks, CancellationToken cancel)
    {
        int turns = data.Turns, flops = data.Flops, total = Classes * data.PublicFlops * flops;
        int n = ranks.Length == 0 ? 0 : Rivers, dimensions = Rivers - 1 + 2 * n;
        var first = Enumerable.Range(0, total).Select(i => new State(i % flops, dimensions)).ToArray();
        var second = Enumerable.Range(0, total * turns).Select(i => new State(i % turns, dimensions)).ToArray();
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
            var outcomes = ranks.AsSpan(i * n, n);
            first[j / turns].Add(rank, table[i].Total, outcomes);
            second[j].Add(rank, table[i].Total, outcomes);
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

    // Preserve the flop and turn partitions from GroupEarlier. Within
    // each remembered history, cluster the cumulative chances to win and
    // to lose against a private river rank <= k. Ties contribute half to
    // each. The final components sum over the whole opposing range.
    private void GroupShowdowns(Shares[] table, Shares[] ranks, int[] shifts, double[] own, CancellationToken cancel)
    {
        var byHistory = Enumerable.Range(0, width / Rivers).Select(_ => new List<State>()).ToArray();
        var entries = new List<(int Index, State State)>();
        for (int block = 0; block < stride; block += width)
        {
            cancel.ThrowIfCancellationRequested();
            foreach (var group in byHistory) group.Clear();
            entries.Clear();
            for (int h = 0; h < Classes; ++h)
            for (int x = 0; x < width; ++x)
            {
                int i = h * stride + block + x;
                double total = table[i].Total;
                if (total == 0) continue;
                int code = x + shifts[i];
                var s = new State(code % Rivers, Rivers * 2) { Weight = own[h] * total };
                double won = 0, lost = 0;
                for (int rank = 0; rank < Rivers; ++rank)
                {
                    var p = ranks[i * Rivers + rank];
                    s.Distribution[rank] = (won += p.Won) / total;
                    s.Distribution[rank + Rivers] = (lost += p.Total - p.Won) / total;
                }
                byHistory[code / Rivers].Add(s);
                entries.Add((i, s));
            }
            foreach (var group in byHistory) Partition(group, Rivers);
            foreach (var (i, s) in entries)
                shifts[i] += s.Group - (i + shifts[i]) % Rivers;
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
        int dimensions = centers[0].Length;
        var means = centers.Select(_ => new double[dimensions]).ToArray();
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
                for (int i = 0; i < dimensions; ++i) means[best][i] += s.Weight * s.Distribution[i];
            }
            if (!changed && it > 0) break;
            for (int k = 0; k < centers.Count; ++k)
                if (weights[k] > 0)
                    for (int i = 0; i < dimensions; ++i) centers[k][i] = means[k][i] / weights[k];
        }
    }
}
