using System.Numerics;
using System.Runtime.CompilerServices;

namespace NpSolver;

// Card = suit * 13 + rank, where 2 is rank 0. The matrix is AA..A2s / AKo..K2s / ... / 32o,22.
public static class Cards
{
    public const int Classes = 169;
    public const int Pairs = 1326;
    public const int Remaining = 1225;
    public const int BoardsPerDeal = 1_712_304; // C(48,5)
    public const string Ranks = "AKQJT98765432";
    public static readonly string[] Names = Enumerable.Range(0, Classes).Select(Name).ToArray();
    public static readonly Holding[] All = (from a in Enumerable.Range(0, 52)
                                           from b in Enumerable.Range(0, a)
                                           select new Holding(a, b, Class(a, b))).ToArray();

    public readonly record struct Holding(int A, int B, int Id)
    {
        public ulong Mask => (1UL << A) | (1UL << B);
    }

    private static string Name(int id)
    {
        int row = id / 13, col = id % 13;
        return row == col ? new string(Ranks[row], 2)
            : $"{Ranks[Math.Min(row, col)]}{Ranks[Math.Max(row, col)]}{(row < col ? "s" : "o")}";
    }

    public static int Class(int a, int b)
    {
        int hi = 12 - Math.Max(a % 13, b % 13), lo = 12 - Math.Min(a % 13, b % 13);
        return a / 13 == b / 13 ? hi * 13 + lo : lo * 13 + hi;
    }

    public static int Combos(int id) => id / 13 == id % 13 ? 6 : id / 13 < id % 13 ? 4 : 12;

    public static int[] DealCounts()
    {
        var counts = new int[Classes * Classes];
        foreach (var h in All)
            foreach (var v in All)
                if ((h.Mask & v.Mask) == 0)
                    counts[h.Id * Classes + v.Id]++;
        return counts;
    }
}

// A larger score wins. Two 13-bit fields select significant ranks then kickers.
public static class HandRank
{
    private static readonly int[] Straights = Enumerable.Range(0, 8192).Select(Straight).ToArray();

    private static int Straight(int mask)
    {
        for (int i = 8; i >= 0; i--)
            if ((mask >> i & 31) == 31) return i + 2;
        return (mask & 0x100f) == 0x100f ? 1 : 0;
    }

    [MethodImpl(MethodImplOptions.AggressiveInlining)]
    private static int High(int mask) => 1 << BitOperations.Log2((uint)mask);

    [MethodImpl(MethodImplOptions.AggressiveInlining)]
    private static int Best(int mask, int n)
    {
        for (int i = BitOperations.PopCount((uint)mask); i > n; --i) mask &= mask - 1;
        return mask;
    }

    [MethodImpl(MethodImplOptions.AggressiveInlining)]
    public static int Evaluate(ulong cards)
    {
        int a = (int)cards & 8191, b = (int)(cards >> 13) & 8191;
        int c = (int)(cards >> 26) & 8191, d = (int)(cards >> 39) & 8191;
        int ranks = a | b | c | d;
        // A flush and quads/full house cannot coexist in seven cards.
        int flush = BitOperations.PopCount((uint)a) >= 5 ? a : BitOperations.PopCount((uint)b) >= 5 ? b :
                    BitOperations.PopCount((uint)c) >= 5 ? c : BitOperations.PopCount((uint)d) >= 5 ? d : 0;
        if (flush != 0)
        {
            int straight = Straights[flush];
            return straight != 0 ? (8 << 26) | straight : (5 << 26) | Best(flush, 5);
        }
        int ab = a & b, cd = c & d;
        int quad = ab & cd;
        if (quad != 0) return (7 << 26) | (quad << 13) | High(ranks ^ quad);
        int trips = (ab & (c | d)) | (cd & (a | b));
        int pairs = ab | cd | ((a | b) & (c | d));
        int three = High(trips);
        if (trips != 0 && (pairs ^ three) != 0)
            return (6 << 26) | (three << 13) | High(pairs ^ three);
        if (Straights[ranks] != 0) return (4 << 26) | Straights[ranks];
        if (trips != 0) return (3 << 26) | (three << 13) | Best(ranks ^ three, 2);
        if ((pairs & (pairs - 1)) != 0)
        {
            int two = Best(pairs, 2);
            return (2 << 26) | (two << 13) | High(ranks ^ two);
        }
        return pairs != 0 ? (1 << 26) | (pairs << 13) | Best(ranks ^ pairs, 3) : Best(ranks, 5);
    }
}
