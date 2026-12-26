namespace NpSolver;

using static Cards;

// Reuse the same suit orbits and hand buckets as the HU continuation. All
// three holdings are sampled independently of the board, then the entire
// proposal is rejected on any collision. Redrawing just the board or one held
// hand would bias the other players' conditional ranges.
public sealed class ThreeBoards
{
    internal readonly Strength.Table Data;
    internal readonly int[] Draw;
    internal static readonly int[][] ByClass = Enumerable.Range(0, Classes)
        .Select(id => Enumerable.Range(0, Pairs).Where(i => All[i].Id == id).ToArray()).ToArray();
    internal int Flops { get; }

    public ThreeBoards(int flops, int workers, Action<string> log, CancellationToken cancel = default)
    {
        Flops = flops;
        Data = Strength.Build(flops, workers, log, cancel);
        Draw = new int[2_598_960];
        int offset = 0;
        for (int i = 0; i < Data.Boards.Length; i++)
        {
            int n = Data.Boards[i].Weight;
            Array.Fill(Draw, i, offset, n);
            offset += n;
        }
        if (offset != Draw.Length) throw new InvalidDataException("Incorrect suit orbit weights.");
    }
}

internal sealed class BoardSampler
{
    private sealed class Distribution
    {
        private readonly int[] alias = new int[Pairs];
        private readonly double[] prob = new double[Pairs];

        public Distribution(double[] range)
        {
            double mean = Maths.Mean(range);
            if (!(mean > 0)) throw new ArgumentException("Empty range for three-way flop.");
            var small = new Stack<int>();
            var big = new Stack<int>();
            for (int i = 0; i < Pairs; ++i)
            {
                prob[i] = range[All[i].Id] / mean;
                (prob[i] < 1 ? small : big).Push(i);
            }
            while (small.Count > 0 && big.Count > 0)
            {
                int a = small.Pop(), b = big.Pop();
                alias[a] = b;
                prob[b] -= 1 - prob[a];
                (prob[b] < 1 ? small : big).Push(b);
            }
            foreach (int i in small) prob[i] = 1;
            foreach (int i in big) prob[i] = 1;
        }

        public int Draw(ref DealRandom rng)
        {
            int i = rng.Next(Pairs);
            return rng.Next(int.MaxValue) < prob[i] * int.MaxValue ? i : alias[i];
        }
    }

    private readonly ThreeBoards boards;
    private DealRandom rng;
    private readonly Distribution[] d;
    private readonly FoldCondition? prior;
    public BoardSampler(ThreeBoards boards, double[][] ranges, int seed, int stream, FoldCondition? prior = null)
    {
        this.prior = prior;
        this.boards = boards;
        rng = new DealRandom(seed, stream);
        d = ranges.Select(x => new Distribution(x)).ToArray();
    }

    public readonly record struct Card(int State, int Rank);
    public readonly record struct Sample(Card A, Card B, Card C)
    {
        public int State(int actor, bool river)
        {
            int state = (actor == 0 ? A : actor == 1 ? B : C).State;
            return river ? state : state / Runouts.Rivers;
        }
        public int Winners(int live)
        {
            int a = (live & 1) != 0 ? A.Rank : -1, b = (live & 2) != 0 ? B.Rank : -1, c = (live & 4) != 0 ? C.Rank : -1;
            int top = Math.Max(a, Math.Max(b, c));
            return (a == top ? 1 : 0) | (b == top ? 2 : 0) | (c == top ? 4 : 0);
        }
    }

    public bool TryDraw(int hero, int hand, out Sample sample)
    {
        var fixedHand = hero < 0 ? null : ThreeBoards.ByClass[hand];
        // A particular hand may block every possible combination of two very
        // narrow ranges. Return no observation in that case instead of hanging.
        for (int tries = 0; tries < 256; ++tries)
        {
            int fixedIndex = fixedHand == null ? -1 : fixedHand[rng.Next(fixedHand.Length)];
            int a = hero == 0 ? fixedIndex : d[0].Draw(ref rng);
            int b = hero == 1 ? fixedIndex : d[1].Draw(ref rng);
            int c = hero == 2 ? fixedIndex : d[2].Draw(ref rng);
            ulong x = All[a].Mask, y = All[b].Mask, z = All[c].Mask;
            if ((x & y) != 0 || ((x | y) & z) != 0) continue;
            if (prior != null && rng.Next(1 << 24) >= prior[All[a].Id, All[b].Id] * (1 << 24)) continue;
            var board = boards.Data.Boards[boards.Draw[rng.Next(boards.Draw.Length)]];
            if ((board.Mask & (x | y | z)) != 0) continue;
            int row = board.Flops[rng.Next(10)];
            var buckets = boards.Data.FlopClass;
            Card Read(int i) => new(buckets[row + i] * Runouts.Rivers + (board.Scores[i] & 7), board.Scores[i] >> 3);
            sample = new(Read(a), Read(b), Read(c));
            return true;
        }
        sample = default;
        return false;
    }
}
