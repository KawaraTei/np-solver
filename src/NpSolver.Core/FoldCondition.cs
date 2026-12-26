namespace NpSolver;

using static Cards;

// Probability that the seats between the first caller/raiser and the third
// participant folded, conditional on BOTH earlier hands. Symmetric in the pair.
internal sealed class FoldCondition
{
    public readonly double[] Weights = new double[Projection.Stride * Classes];
    public double this[int a, int b] => Weights[a * Projection.Stride + b];
}

// For two fixed hands, removing their cards independently subtracts four
// cross-pairs twice. Recover their class weights once from the exact deal
// counts. At each CFR step this avoids a full 169^3 contraction per action.
internal sealed class FoldProjector
{
    private readonly record struct Cross(int Index, double Multiplier);
    private readonly Cross[][] correction = new Cross[Classes * Classes][];
    private readonly Equity eq;

    public FoldProjector(Projection projection)
    {
        eq = projection.Eq;
        for (int a = 0; a < Classes; a++)
        for (int b = a; b < Classes; b++)
        {
            int i = a * Classes + b;
            var terms = new List<Cross>(8);
            for (int c = 0; c < Classes; c++)
            {
                double visible = (double)projection.Table.Deals[i * Classes + c] / eq.Deals[i];
                double x = visible + Combos(c) - Remaining * (eq.Given[a * Classes + c] + eq.Given[b * Classes + c]);
                if (x > 1e-10) terms.Add(new(c, x));
            }
            if (Math.Abs(terms.Sum(t => t.Multiplier) - 4) > 1e-9)
                throw new InvalidOperationException("Four cross-pairs expected.");
            correction[i] = terms.ToArray();
        }
    }

    public void Project(double[] fold, FoldCondition? previous, FoldCondition target)
    {
        var visible = new double[Classes];
        Maths.Product(eq.Given, fold, visible);
        double total = Maths.Mean(fold) * Pairs;
        for (int a = 0; a < Classes; a++)
        for (int b = a; b < Classes; b++)
        {
            double count = (visible[a] + visible[b]) * Remaining - total;
            foreach (var term in correction[a * Classes + b]) count += term.Multiplier * fold[term.Index];
            double p = Math.Clamp(count / ThreeWayChance.Last, 0, 1) * (previous?[a, b] ?? 1);
            target.Weights[a * Projection.Stride + b] = target.Weights[b * Projection.Stride + a] = p;
        }
    }
}
