namespace NpSolver;

// Mass excludes the player's own range. A preflop deviation can reach a
// holding the training range never plays. Best and checkdown are bb at
// entry to the flop, with the previous investment already sunk.
public sealed record BoardPrices(int[] Combos, double[] Mass, double[] Best, double[] Checkdown);

public sealed partial class BoardGame
{
    // Borrow the fixed average opponent policy, including the compact river
    // histories. Only the evaluating player's hand dimension is extended.
    private BoardGame(BoardGame source, BoardDeals expanded)
    {
        pot = source.pot;
        stack = source.stack;
        rules = source.rules;
        first = source.first;
        policy = source.policy;
        later = source.later;
        deals = expanded;
        frames = Enumerable.Range(0, source.frames.Length).Select(_ => new Frame(deals.Ranges)).ToArray();
        phase = Phase.Final;
    }

    public BoardPrices[] PriceAllHands(BoardResult result)
    {
        if (phase != Phase.Final || result.Iterations != step || deals.Board.Length != 3)
            throw new InvalidOperationException("Price the finished flop game.");
        return [Price(0), Price(1)];

        BoardPrices Price(int hero)
        {
            int other = 1 - hero;
            var raw = new[] { new double[Cards.Pairs], new double[Cards.Pairs] };
            foreach (int seat in new[] { hero, other })
            {
                var range = deals.Ranges[seat];
                for (int i = 0; i < range.Hands.Length; i++)
                    raw[seat][BoardCards.ComboId(range.Hands[i])] = range.Weights[i];
            }
            var original = raw[hero];
            raw[hero] = Enumerable.Repeat(1d, Cards.Pairs).ToArray();
            var wide = new BoardDeals(deals.Board, raw, 0, deals.Rivers.Length > 0);
            var opp = wide.Ranges[other];
            if (!opp.Hands.SequenceEqual(deals.Ranges[other].Hands))
                throw new InvalidOperationException("Opponent hand order changed.");
            var hands = wide.Ranges[hero];
            var probe = new BoardGame(this, wide);
            var best = new double[hands.Width];
            var mass = new double[hands.Width];
            var passive = new double[hands.Width];
            probe.Visit(first, policy, 0, wide.Here, 0, 0, hero, hands.Weights, opp.Weights,
                best, true, later, BeforeDraw);
            wide.Here.Count(hero, opp.Weights, mass);
            wide.Here.Difference(hero, opp.Weights, mass, passive);
            var combos = Array.ConvertAll(hands.Hands, BoardCards.ComboId);
            double value = 0;
            for (int i = 0; i < combos.Length; ++i)
            {
                value += original[combos[i]] * best[i];
                if (mass[i] == 0) continue;
                best[i] /= mass[i];
                passive[i] = (pot - rules.Fee(pot)) * .5 * (1 + passive[i] / mass[i]);
            }
            // Reconstruct each seat's ordinary best response on the original
            // range. This also checks card removal and the stored river policy.
            double expected = result.Ev[hero] + result.Gain[hero];
            if (!(Math.Abs(value / deals.Mass - expected) < 1e-8))
                throw new InvalidOperationException("Expanded best response does not match the trained game.");
            int n = combos.Length;
            return new(combos, mass[..n], best[..n], passive[..n]);
        }
    }
}
