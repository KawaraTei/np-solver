using System.Runtime.Intrinsics;

namespace NpSolver;

// Public card code in text uses the same order as the browser. Internally we
// retain the evaluator's suit-major bit positions. A range is *per combo*.
public static class BoardCards
{
    private const string Suits = "shdc";
    public static int Card(string name)
    {
        if (name.Length != 2 || Cards.Ranks.IndexOf(name[0]) is not (>= 0 and <= 12) ||
            Suits.IndexOf(name[1]) < 0) throw new ArgumentException("Invalid card " + name);
        return 13 * Suits.IndexOf(name[1]) + 12 - Cards.Ranks.IndexOf(name[0]);
    }

    public static ulong Mask(IEnumerable<string> board)
    {
        ulong mask = 0;
        foreach (var name in board)
        {
            ulong bit = 1UL << Card(name);
            if ((mask & bit) != 0) throw new ArgumentException("Duplicate board card " + name);
            mask |= bit;
        }
        return mask;
    }

    public static int ComboId(Cards.Holding h)
    {
        static int Browser(int card) => (12 - card % 13) * 4 + card / 13;
        int a = Browser(h.A), b = Browser(h.B);
        if (a > b) (a, b) = (b, a);
        return a * (103 - a) / 2 + b - a - 1;
    }

    public static double[] Expand(double[] classes)
    {
        if (classes.Length != Cards.Classes) throw new ArgumentException("Expected 169 hand weights.");
        var range = new double[Cards.Pairs];
        foreach (var h in Cards.All) range[ComboId(h)] = classes[h.Id];
        return range;
    }

    // Relative thresholds on the two seats separately can drop *all* the
    // legal deals when both players' most likely hands need the same card.
    // Bound the loss of joint reach on the current board before allocating
    // the action tree. Never introduce a hand absent from the parent.
    public static double EffectiveCutoff(string[] board, double[][] ranges, double cutoff, double maxPairLoss)
    {
        if (!(cutoff >= 0 && cutoff < 1 && maxPairLoss >= 0 && maxPairLoss < 1) || ranges.Length != 2)
            throw new ArgumentException("Invalid range cutoff or allowed loss.");
        ulong mask = Mask(board);
        var a = new BoardRange(ranges[0], mask, 0);
        var b = new BoardRange(ranges[1], mask, 0);
        while (cutoff > 0)
        {
            double kept = 0, lost = 0;
            for (int i = 0; i < a.Hands.Length; i++)
            for (int j = 0; j < b.Hands.Length; j++)
            {
                if ((a.Hands[i].Mask & b.Hands[j].Mask) != 0) continue;
                double mass = a.Weights[i] * b.Weights[j];
                if (a.Weights[i] >= cutoff && b.Weights[j] >= cutoff) kept += mass;
                else lost += mass;
            }
            if (kept + lost == 0) throw new ArgumentException("No compatible hands before trimming.");
            if (lost <= maxPairLoss * (kept + lost)) break;
            cutoff = cutoff > 1e-10 ? cutoff / 10 : 0;
        }
        return cutoff;
    }
}

internal sealed class BoardRange
{
    public readonly Cards.Holding[] Hands;
    public readonly double[] Weights;
    public readonly double Removed;
    public int Width => Weights.Length;

    public BoardRange(double[] raw, ulong board, double cutoff)
    {
        if (raw.Length != Cards.Pairs || raw.Any(x => !double.IsFinite(x) || x < 0))
            throw new ArgumentException("Invalid combo weights.");
        var available = Cards.All.Where(h => (h.Mask & board) == 0 && raw[BoardCards.ComboId(h)] > 0)
            .OrderBy(BoardCards.ComboId).ToArray();
        if (available.Length == 0) throw new ArgumentException("No hands left on this board.");
        double high = available.Max(h => raw[BoardCards.ComboId(h)]);
        Hands = available.Where(h => raw[BoardCards.ComboId(h)] >= high * cutoff).ToArray();
        Weights = new double[(Hands.Length + 7) & ~7];
        for (int i = 0; i < Hands.Length; i++) Weights[i] = raw[BoardCards.ComboId(Hands[i])] / high;
        Removed = Math.Max(0, 1 - Weights.Sum() * high / available.Sum(h => raw[BoardCards.ComboId(h)]));
    }
}

// The visible street is solved with one more round of betting. A called
// all-in, or the end of this lookahead, runs out every remaining legal card.
// No input identifying the example's *next* card is accepted here.
internal sealed class BoardDeals
{
    public readonly string[] Board;
    public readonly BoardRange[] Ranges;
    public readonly Showdown Here;
    public readonly Showdown[] Next;
    public readonly Showdown[][] Rivers = [];
    public readonly double Mass;
    public readonly int Draws;

    public BoardDeals(string[] board, double[][] ranges, double cutoff, bool dealRivers = false)
    {
        if (board.Length is < 3 or > 5 || !(cutoff >= 0 && cutoff < 1) || ranges.Length != 2)
            throw new ArgumentException("Invalid board or range cutoff.");
        ulong mask = BoardCards.Mask(board);
        Board = board.ToArray();
        Ranges = Array.ConvertAll(ranges, v => new BoardRange(v, mask, cutoff));
        var available = Enumerable.Range(0, 52).Where(c => (mask & (1UL << c)) == 0).ToArray();
        Draws = available.Length - 4;
        var overlap = new int[2][];
        for (int seat = 0; seat < 2; ++seat)
        {
            var indices = Ranges[1 - seat].Hands.Select((h, i) => (h, i)).ToDictionary(x => x.h, x => x.i);
            overlap[seat] = Array.ConvertAll(Ranges[seat].Hands, h => indices.GetValueOrDefault(h, -1));
        }
        int[][] Rank(ulong m) => Array.ConvertAll(Ranges, r => Array.ConvertAll(r.Hands,
            h => (h.Mask & m) == 0 ? HandRank.Evaluate(m | h.Mask) : -1));

        Here = new Showdown(Ranges, overlap, 0, board.Length == 5 ? Rank(mask) : null);
        var mass = new double[Ranges[0].Width];
        Here.Count(0, Ranges[1].Weights, mass);
        Mass = Ranges[0].Weights.Zip(mass, (w, m) => w * m).Sum();
        if (!(Mass > 1e-12)) throw new ArgumentException("No compatible hands.");
        if (board.Length == 5) { Next = []; return; }

        Next = new Showdown[available.Length];
        if (board.Length == 4)
        {
            for (int i = 0; i < available.Length; ++i)
            {
                ulong bit = 1UL << available[i];
                var ranks = Rank(mask | bit);
                Next[i] = new Showdown(Ranges, overlap, bit, ranks);
                Here.Accumulate(ranks);
            }
        }
        else
        {
            if (dealRivers) Rivers = Array.ConvertAll(available, _ => new Showdown[available.Length - 1]);
            for (int i = 0; i < available.Length; ++i)
                Next[i] = new Showdown(Ranges, overlap, 1UL << available[i], null);
            // The two orders have identical showdown ordering, but their
            // turn strategies use separate public observations.
            for (int i = 0; i < available.Length; ++i)
            for (int j = 0; j < i; ++j)
            {
                ulong pair = (1UL << available[i]) | (1UL << available[j]);
                var ranks = Rank(mask | pair);
                // Showdown order can be shared, but the two orders of public
                // observations will always have separate regret tables.
                if (dealRivers) Rivers[i][j] = Rivers[j][i - 1] = new Showdown(Ranges, overlap, pair, ranks);
                Next[i].Accumulate(ranks);
                Next[j].Accumulate(ranks);
            }
            foreach (var turn in Next)
            {
                turn.Finish(Draws - 1);
                Here.Include(turn);
            }
        }
        Here.Finish(Draws);
    }
}

internal sealed partial class Showdown
{
    private readonly BoardRange[] ranges;
    // At most 1,326 private hands per seat, 52 different cards. The
    // public cards and overlap indices stay fixed for every traversal.
    private readonly record struct Hand(short Id, short Same, byte A, byte B);
    private readonly Hand[][] live;
    // Matrix rows index the opponent. Entry = P(win) - P(loss).
    private readonly double[][]? advantage;
    private readonly Hand[][]? events;

    public Showdown(BoardRange[] ranges, int[][] same, ulong blocked, int[][]? ranks)
    {
        this.ranges = ranges;
        live = new Hand[2][];
        for (int seat = 0; seat < 2; seat++)
        {
            var hands = ranges[seat].Hands;
            var present = new List<Hand>(hands.Length);
            for (int i = 0; i < hands.Length; i++)
            {
                var h = hands[i];
                if ((h.Mask & blocked) == 0)
                    present.Add(new((short)i, (short)same[seat][i], (byte)h.A, (byte)h.B));
            }
            live[seat] = present.ToArray();
        }
        if (ranks == null)
        {
            int length = ranges[0].Width * ranges[1].Width;
            advantage = [new double[length], new double[length]];
            return;
        }
        // At a known river, use a linear sweep. Each opponent weight is
        // added in halves on either side of all hands tying its rank.
        events = new Hand[2][];
        for (int h = 0; h < 2; h++)
        {
            var items = new List<Hand>(live[h].Length + 2 * live[1-h].Length);
            var byRank = live[h].Select(p => (rank: ranks[h][p.Id], hand: p))
                .Concat(live[1-h].Select(p => (rank: ranks[1-h][p.Id], hand: p with { Id = (short)~p.Id })))
                .GroupBy(x => x.rank, x => x.hand).OrderBy(g => g.Key);
            foreach (var group in byRank)
            {
                var opp = group.Where(p => p.Id < 0).ToArray();
                items.AddRange(opp);
                items.AddRange(group.Where(p => p.Id >= 0));
                items.AddRange(opp);
            }
            events[h] = items.ToArray();
        }
    }

    public void Count(int hero, double[] opp, double[] mass)
    {
        Span<double> cards = stackalloc double[52];
        cards.Clear();
        double total = 0;
        foreach (var h in live[1-hero])
        {
            double w = opp[h.Id];
            total += w;
            cards[h.A] += w;
            cards[h.B] += w;
        }
        Array.Clear(mass);
        foreach (var h in live[hero])
        {
            double p = total - cards[h.A] - cards[h.B] + (h.Same >= 0 ? opp[h.Same] : 0);
            mass[h.Id] = p > 1e-13 * total ? p : 0;
        }
    }

    public void Accumulate(int[][] ranks)
    {
        var raw = advantage![0];
        int width = ranges[0].Width;
        var left = ranks[0];
        for (int j = 0; j < ranks[1].Length; j++)
        {
            int v = ranks[1][j];
            if (v < 0) continue;
            int start = j * width;
            for (int i = 0; i < left.Length; i++)
                if (left[i] >= 0) raw[start + i] += left[i].CompareTo(v);
        }
    }

    public void Include(Showdown next)
    {
        var src = next.advantage![0];
        var dest = advantage![0];
        for (int i = 0; i < src.Length; ++i) dest[i] += src[i];
    }

    public void Finish(int runouts)
    {
        var a = ranges[0];
        var b = ranges[1];
        var fwd = advantage![0];
        var rev = advantage[1];
        for (int j = 0; j < b.Hands.Length; j++)
        for (int i = 0; i < a.Hands.Length; i++)
        {
            int k = j * a.Width + i;
            double v = (a.Hands[i].Mask & b.Hands[j].Mask) == 0 ? fwd[k] / runouts : 0;
            fwd[k] = v;
            rev[i * b.Width + j] = -v;
        }
    }

    public void Difference(int hero, double[] opp, double[] mass, double[] output)
    {
        int n = ranges[hero].Width;
        Array.Clear(output, 0, n);
        if (advantage != null)
        {
            var matrix = advantage[hero];
            for (int j = 0; j < opp.Length; ++j)
            {
                double weight = opp[j];
                if (weight == 0) continue;
                int offset = j * n;
                if (Vector512.IsHardwareAccelerated)
                {
                    var factor = Vector512.Create(weight);
                    for (int i = 0; i < n; i += 8)
                        (Vector512.LoadUnsafe(ref output[i]) + factor *
                            Vector512.LoadUnsafe(ref matrix[offset + i])).StoreUnsafe(ref output[i]);
                }
                else for (int i = 0; i < n; i++) output[i] += weight * matrix[offset + i];
            }
            return;
        }

        Span<double> lower = stackalloc double[52];
        lower.Clear();
        double sum = 0;
        foreach (var h in events![hero])
        {
            int item = h.Id;
            if (item < 0)
            {
                double w = opp[~item];
                lower[h.A] += w;
                lower[h.B] += w;
                sum += w;
            }
            else
            {
                double twiceWins = sum - lower[h.A] - lower[h.B] + (h.Same >= 0 ? opp[h.Same] : 0);
                output[item] = Math.Clamp(twiceWins - mass[item], -mass[item], mass[item]);
            }
        }
    }

    // Row major BB x BTN. Serialize signed showdown counts, not a strategy.
    // An illegal matchup is masked by the caller before looking up this cell.
    public byte[] Counts(int runouts)
    {
        var a = ranges[0];
        var b = ranges[1];
        var bytes = new byte[a.Hands.Length * b.Hands.Length * (runouts > 127 ? 2 : 1)];
        for (int i = 0; i < a.Hands.Length; i++)
        for (int j = 0; j < b.Hands.Length; j++)
        {
            double count = advantage![0][j * a.Width + i] * runouts;
            int n = (int)Math.Round(count);
            if (Math.Abs(count - n) > 1e-6 || Math.Abs(n) > runouts)
                throw new InvalidDataException("Invalid showdown counts.");
            int k = i * b.Hands.Length + j;
            if (runouts > 127)
                System.Buffers.Binary.BinaryPrimitives.WriteInt16LittleEndian(bytes.AsSpan(2*k), checked((short)n));
            else bytes[k] = unchecked((byte)(sbyte)n);
        }
        return bytes;
    }
}
