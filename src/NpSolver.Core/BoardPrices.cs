namespace NpSolver;

// Mass excludes the player's own range. A preflop deviation can reach a
// holding the training range never plays. Best and checkdown are bb at
// entry to the flop, with the previous investment already sunk.
public sealed record BoardPrices(int[] Combos, double[] Mass, double[] Best, double[] Checkdown);

// All arrays are indexed [BB, BTN]. OpponentBest measures how much more
// the opponent can win when this seat reverts to the shorter lookahead.
public sealed record FlopAudit(double[] Fixed, double[] BestAfter, double[] OpponentBest,
    double[] OpponentExtra, double[] CombinedGain, double[] CombinedEv);

public sealed partial class BoardGame
{
    private bool[]? fixedFlop;

    // Hold one player's first decision fixed throughout training. A locked
    // strategy gets no regret update, so CopyAverageTo retains its input
    // play. Other hands and later decisions still see the changed reach.
    public void LockFirstDecision(BoardResult source, int seat)
    {
        if (phase != Phase.Train || step != 0 || fixedFlop != null || seat is not (0 or 1) ||
            deals.Board.Length != 3 || first.Nodes[0].Edges is not [{ Move: "Check", Child: 1 }] ||
            source.Nodes.Length != first.Nodes.Count ||
            !deals.Ranges[seat].Hands.Select(BoardCards.ComboId).SequenceEqual(source.Combos[seat]))
            throw new ArgumentException("Expected a fresh checked flop with the same hands.");
        int[] ids = seat == 1 ? [1] : first.Nodes[1].Edges.Skip(1).Select(e => e.Child!.Value).ToArray();
        var locked = new bool[first.Nodes.Count];
        foreach (int id in ids)
        {
            var node = source.Nodes[id];
            if (node.Actor != seat || first.Nodes[id].Actor != seat ||
                !node.Actions.Select(a => (a.Move,a.To)).SequenceEqual(
                    first.Nodes[id].Edges.Select(e => (e.Move,e.To / 100d))))
                throw new ArgumentException("Locked action menu differs.");
            var mix = Array.ConvertAll(node.Actions, a => a.Mix);
            for (int h = 0; h < source.Combos[seat].Length; ++h)
                if (mix.Any(p => !(p[h] is >= 0 and <= 1.00000001)) || Math.Abs(mix.Sum(p => p[h])-1) > 1e-8)
                    throw new ArgumentException("Invalid locked strategy.");
            policy.Nodes[id].SetPlay(mix);
            locked[id] = true;
        }
        fixedFlop = locked;
    }

    // Best-response improvement if the lock were removed after both
    // players have adapted. No change to the stored constrained solution.
    public double ReleasedGain(BoardResult result)
    {
        if (phase != Phase.Final || fixedFlop == null || result.Iterations != step)
            throw new InvalidOperationException("Finish the locked game first.");
        var locked = fixedFlop;
        int seat = first.Nodes[Array.IndexOf(locked, true)].Actor;
        try
        {
            fixedFlop = null;
            double gain = Run(seat, true) - result.Ev[seat];
            if (!(gain >= result.Gain[seat] - 1e-8)) throw new InvalidOperationException("Lock improved the best response.");
            return gain;
        }
        finally { fixedFlop = locked; }
    }

    // A rare size may be followed poorly by the average strategy. Price it
    // again with the player's own later decisions optimized. Separately
    // allow the opponent to react, including to a different CB composition.
    public FlopAudit AuditFirstDecisions(BoardResult final, BoardResult shorter)
    {
        if (phase != Phase.Final || fixedFlop != null || deals.Board.Length != 3 || step != final.Iterations ||
            step != shorter.Iterations || first.Nodes[0].Edges is not [{Move:"Check", Child:1}] ||
            final.Nodes.Length != shorter.Nodes.Length ||
            !final.Combos[0].SequenceEqual(shorter.Combos[0]) ||
            !final.Combos[1].SequenceEqual(shorter.Combos[1]))
            throw new ArgumentException("Expected paired checked-flop games with the same hands and iterations.");

        int[][] decisions = [final.Nodes[1].Actions.Skip(1).Select(a => a.Next!.Value).ToArray(), [1]];
        var original = new Dictionary<int,double[][]>();
        foreach (int seat in new[] {0,1})
        foreach (int id in decisions[seat])
        {
            var a = final.Nodes[id];
            var b = shorter.Nodes[id];
            if (a.Actor != seat || b.Actor != seat ||
                !a.Actions.Select(x => (x.Move,x.To)).SequenceEqual(b.Actions.Select(x => (x.Move,x.To))))
                throw new InvalidDataException("Flop actions differ between arms.");
            original[id] = Array.ConvertAll(policy.Nodes[id].Play, v => (double[])v.Clone());
        }
        void Switch(int seat, bool useShort)
        {
            foreach (int id in decisions[seat])
                policy.Nodes[id].SetPlay(useShort
                    ? Array.ConvertAll(shorter.Nodes[id].Actions, a => a.Mix) : original[id]);
        }
        var direct = new double[2];
        var follow = new double[2];
        var opponent = new double[2];
        var extra = new double[2];
        var joint = new double[2];
        var ev = new double[2];
        try
        {
            for (int s = 0; s < 2; s++)
            {
                int other = 1 - s;
                fixedFlop = new bool[first.Nodes.Count];
                foreach (int id in decisions[s]) fixedFlop[id] = true;
                double after = Run(s, true);
                Switch(s, true);
                double previous = Run(s, true);
                fixedFlop = null;
                double played = Run(s, false);
                direct[s] = final.Ev[s] - played;
                follow[s] = after - previous;
                if (after < final.Ev[s] - 1e-8 || after > final.Ev[s] + final.Gain[s] + 1e-8 ||
                    previous < played - 1e-8 || previous > final.Ev[s] + final.Gain[s] + 1e-8)
                    throw new InvalidDataException("Conditional response outside value bounds.");
                double best = Run(other, true);
                opponent[s] = best - final.Ev[other] - final.Gain[other];
                extra[s] = best - Run(other, false) - final.Gain[other];
                Switch(s, false);
            }
            Switch(0, true);
            Switch(1, true);
            for (int s = 0; s < 2; s++)
            {
                ev[s] = Run(s, false);
                joint[s] = Run(s, true) - ev[s];
                if (!(joint[s] >= -1e-8)) throw new InvalidDataException("Invalid joint best response.");
            }
            return new(direct, follow, opponent, extra, joint, ev);
        }
        finally
        {
            fixedFlop = null;
            Switch(0, false);
            Switch(1, false);
        }
    }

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
        if (phase != Phase.Final || fixedFlop != null || result.Iterations != step || deals.Board.Length != 3)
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
