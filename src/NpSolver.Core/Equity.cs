namespace NpSolver;

using static Cards;

public sealed class Equity
{
    public readonly int[] Deals = DealCounts();
    public readonly int[] Wins = new int[Classes * Classes];
    public readonly double[] Share = new double[Classes * Classes];
    public readonly double[] Given = new double[Classes * Classes];

    public Equity()
    {
        using var stream = typeof(Equity).Assembly.GetManifestResourceStream("hu.win")
            ?? throw new InvalidDataException("Missing hu.win. Run tools/Equity first.");
        using var reader = new BinaryReader(stream);
        for (int k = 0; k < Wins.Length; k++) Wins[k] = reader.ReadInt32();
        if (stream.Position != stream.Length) throw new InvalidDataException("Invalid equity table length.");
        for (int h = 0; h < Classes; h++)
        for (int v = 0; v < Classes; v++)
        {
            int k = h * Classes + v;
            int total = Deals[k] * BoardsPerDeal;
            int ties = total - Wins[k] - Wins[v * Classes + h];
            if (Wins[k] < 0 || ties < 0 || ties >= total)
                throw new InvalidDataException($"Invalid equity for {Names[h]} vs {Names[v]}.");
            Share[k] = (Wins[k] + ties * 0.5) / total;
            Given[k] = (double)Deals[k] / (Combos(h) * Remaining);
        }
    }
}
