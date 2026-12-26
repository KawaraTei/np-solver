using System.Diagnostics;
using System.Numerics;
using NpSolver;
using static NpSolver.Cards;

if (args.Length is < 1 or > 2)
{
    Console.Error.WriteLine("Usage: Equity <output.win> [threads]");
    return 2;
}
int threads = args.Length == 2 ? int.Parse(args[1]) : Math.Clamp(Environment.ProcessorCount / 2, 1, 8);
if (threads < 1 || threads > 64) throw new ArgumentOutOfRangeException(nameof(threads));
var clock = Stopwatch.StartNew();
var boards = CanonicalBoards().ToArray();
if (boards.Length != 134459 || boards.Sum(b => b.Weight) != 2598960)
    throw new InvalidDataException("Board orbit counts disagree.");
Console.WriteLine($"{boards.Length:N0} board orbits, {threads} workers.");
var total = new int[Classes * Classes];
int complete = 0;
Parallel.ForEach(boards, new ParallelOptions { MaxDegreeOfParallelism = threads }, () => new Tally(),
    (b, _, local) =>
    {
        local.Count(b.Mask, b.Weight);
        int n = Interlocked.Increment(ref complete);
        if (n % 20000 == 0) Console.WriteLine($"{n:N0} / {boards.Length:N0} ({clock.Elapsed.TotalSeconds:F1}s)");
        return local;
    },
    local =>
    {
        lock (total)
            local.Merge(total);
    });
var deals = DealCounts();
for (int i = 0; i < Classes; i++)
for (int j = 0; j < Classes; j++)
{
    int k = i * Classes + j;
    if (total[k] <= 0 || total[k] + total[j * Classes + i] >= deals[k] * Runouts)
        throw new InvalidDataException($"Invalid at {Names[i]}/{Names[j]}.");
}
Directory.CreateDirectory(Path.GetDirectoryName(Path.GetFullPath(args[0]))!);
using (var file = new BinaryWriter(File.Create(args[0])))
    foreach (int wins in total) file.Write(wins);
Console.WriteLine($"{total.Length * 4:N0} bytes, {clock.Elapsed.TotalSeconds:F2}s, peak working set {Process.GetCurrentProcess().PeakWorkingSet64 / 1048576.0:F1} MiB.");
return 0;

static IEnumerable<(ulong Mask, int Weight)> CanonicalBoards()
{
    // One representative per S4 orbit: sort the four 13-bit suit masks in descending order.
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

sealed class Tally
{
    // Keep padded rows local to the worker so a whole vector can be added at a time.
    private const int Width = 192;
    private readonly ulong[] sorted = new ulong[1081];
    private readonly int[] weaker = new int[Width];
    private readonly int[] byCard = new int[52 * 52];
    private readonly int[] counts = new int[52];
    private readonly int[] rows = new int[Classes * Width];

    public void Count(ulong board, int weight)
    {
        int count = 0;
        for (int i = 0; i < All.Length; i++)
        {
            ulong mask = All[i].Mask;
            if ((board & mask) != 0) continue;
            sorted[count++] = ((ulong)HandRank.Evaluate(board | mask) << 16) | (ushort)i;
        }
        Array.Sort(sorted);
        Array.Clear(weaker);
        Array.Clear(counts);
        for (int first = 0; first < count;)
        {
            int end = first + 1;
            while (end < count && sorted[first] >> 16 == sorted[end] >> 16) end++;
            // Only strictly weaker hands count. Ties follow from total - wins - losses.
            for (int i = first; i < end; i++)
            {
                var h = All[(ushort)sorted[i]];
                int offset = h.Id * Width;
                for (int j = 0; j < Width; j += Vector<int>.Count)
                    (new Vector<int>(rows, offset + j) + new Vector<int>(weaker, j)).CopyTo(rows, offset + j);
                // A strictly weaker hand can block at most one of hero's two cards.
                RemoveBlocked(h.A, offset, weight);
                RemoveBlocked(h.B, offset, weight);
            }
            for (int i = first; i < end; i++)
            {
                var h = All[(ushort)sorted[i]];
                weaker[h.Id] += weight;
                byCard[52 * h.A + counts[h.A]++] = h.Id;
                byCard[52 * h.B + counts[h.B]++] = h.Id;
            }
            first = end;
        }
    }

    private void RemoveBlocked(int card, int offset, int weight)
    {
        int end = card * 52 + counts[card];
        for (int i = card * 52; i < end; i++) rows[offset + byCard[i]] -= weight;
    }

    public void Merge(int[] destination)
    {
        for (int i = 0; i < Classes; i++)
        for (int j = 0; j < Classes; j++)
            destination[i * Classes + j] += rows[i * Width + j];
    }
}
