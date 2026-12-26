using System.Runtime.Intrinsics;

namespace NpSolver;

// At the river every terminal uses the same four chance matrices. Pack one
// public group at a time in strips of 64 adjacent outputs. Each nonzero
// opponent weight can then feed eight vector sums without touching scratch
// memory in the inner loop. The order within each of the eight partial sums
// and the final reduction match Maths.Product, even for sparse inputs.
internal sealed class RiverProducts(int width, int count)
{
    private const int Strip = 64;
    public static bool Supports(int n) => Maths.UsesColumns(n) && n % Strip == 0;
    public int Group { get; private set; } = -1;
    private readonly double[][] strips = Enumerable.Range(0, 4).Select(_ => new double[width * count]).ToArray();

    public void Pack(Joint.Street river, int group)
    {
        for (int hero = 0; hero < 2; hero++)
        {
            Copy(river.Mass[1 - hero], strips[hero]);
            Copy(river.WinT![hero], strips[hero + 2]);
        }
        Group = group;

        void Copy(double[] columns, double[] target)
        {
            int start = group * count * width;
            for (int block = 0; block < target.Length; block += width * width)
            for (int j = 0; j < width; j++)
            {
                int k = (j & 7) * (width / 8) + (j >> 3);
                for (int i = 0; i < width; i += Strip)
                    Array.Copy(columns, start + block + j * width + i,
                        target, block + i * width + k * Strip, Strip);
            }
        }
    }

    public void Invalidate() => Group = -1;

    public void Multiply(int hero, bool showdown, double[] x, double[] output)
    {
        var data = strips[hero + (showdown ? 2 : 0)];
        Span<int> offsets = stackalloc int[width];
        Span<double> weights = stackalloc double[width];
        Span<int> ends = stackalloc int[8];
        Span<double> lanes = stackalloc double[8 * Strip];
        for (int block = 0; block < count; block += width)
        {
            int length = 0;
            for (int p = 0; p < 8; p++)
            {
                for (int j = p; j < width; j += 8)
                {
                    double w = x[block + j];
                    if (w == 0) continue;
                    offsets[length] = ((width / 8) * p + (j >> 3)) * Strip;
                    weights[length++] = w;
                }
                ends[p] = length;
            }
            if (length == 0)
            {
                Array.Clear(output, block, width);
                continue;
            }
            for (int i = 0; i < width; i += Strip)
            {
                ref var mat = ref data[(block + i) * width];
                int q = 0;
                for (int p = 0; p < 8; p++)
                {
                    var s0 = Vector512<double>.Zero;
                    var s1 = s0; var s2 = s0; var s3 = s0;
                    var s4 = s0; var s5 = s0; var s6 = s0; var s7 = s0;
                    for (; q < ends[p]; q++)
                    {
                        nuint k = (uint)offsets[q];
                        var w = Vector512.Create(weights[q]);
                        s0 += w * Vector512.LoadUnsafe(ref mat, k);
                        s1 += w * Vector512.LoadUnsafe(ref mat, k + 8);
                        s2 += w * Vector512.LoadUnsafe(ref mat, k + 16);
                        s3 += w * Vector512.LoadUnsafe(ref mat, k + 24);
                        s4 += w * Vector512.LoadUnsafe(ref mat, k + 32);
                        s5 += w * Vector512.LoadUnsafe(ref mat, k + 40);
                        s6 += w * Vector512.LoadUnsafe(ref mat, k + 48);
                        s7 += w * Vector512.LoadUnsafe(ref mat, k + 56);
                    }
                    ref var dest = ref lanes[p * Strip];
                    s0.StoreUnsafe(ref dest);
                    s1.StoreUnsafe(ref dest, 8);
                    s2.StoreUnsafe(ref dest, 16);
                    s3.StoreUnsafe(ref dest, 24);
                    s4.StoreUnsafe(ref dest, 32);
                    s5.StoreUnsafe(ref dest, 40);
                    s6.StoreUnsafe(ref dest, 48);
                    s7.StoreUnsafe(ref dest, 56);
                }
                for (int k = 0; k < Strip; k += 8)
                {
                    ref var v = ref lanes[k];
                    var a = Vector512.LoadUnsafe(ref v) + Vector512.LoadUnsafe(ref v, Strip * 4);
                    var b = Vector512.LoadUnsafe(ref v, Strip) + Vector512.LoadUnsafe(ref v, Strip * 5);
                    var c = Vector512.LoadUnsafe(ref v, Strip * 2) + Vector512.LoadUnsafe(ref v, Strip * 6);
                    var d = Vector512.LoadUnsafe(ref v, Strip * 3) + Vector512.LoadUnsafe(ref v, Strip * 7);
                    ((a + b) + (c + d)).StoreUnsafe(ref output[block + i + k]);
                }
            }
        }
    }
}
