using System.Buffers.Binary;
using System.Runtime.InteropServices;
using System.Security.Cryptography;

namespace NpSolver;

public sealed partial class BoardGame
{
    // Feed a *fixed* CPU strategy to the independent GPU traversal. Each
    // history is in graph order, with only live hand slots for each seat.
    // The rank table, chip tree and exact hand order come from raised-input.
    internal void WriteAveragePolicy(Stream destination)
    {
        if (phase != Phase.Final || deals.Board.Length != 3 || later.Any(t => t.Rivers == null))
            throw new InvalidOperationException("Finish the three-street game before exporting.");
        void Write(BettingRound graph, Policy state, bool river)
        {
            for (int i = 0; i < graph.Nodes.Count; ++i)
            {
                int n = deals.Ranges[graph.Nodes[i].Actor].Hands.Length;
                var strategy = state.Nodes[i];
                if (river) strategy.RestoreRiverPlay(true);
                foreach (var play in strategy.Play)
                    destination.Write(MemoryMarshal.AsBytes(play.AsSpan(0, n)));
            }
        }
        Write(first, policy, false);
        foreach (var turn in later)
        {
            foreach (var state in turn.States) Write(turn.Graph, state, false);
            foreach (var river in turn.Rivers!)
                foreach (var state in river.States) Write(river.Graph, state, true);
        }
    }

    // A three-size solve has several GiB of mutable state. Stream directly
    // from its existing arrays. Never allocate a second tree or encode doubles
    // as JSON. The caller binds the file to a particular game and step plan.
    public int Iterations => step;

    public void SaveTraining(string path, string identity, double seconds, double cpuSeconds)
    {
        if (phase != Phase.Train || step == 0) throw new InvalidOperationException("No training state to save.");
        string tmp = path + "." + Guid.NewGuid().ToString("N") + ".tmp";
        try
        {
            using (var file = new FileStream(tmp, FileMode.CreateNew, FileAccess.Write, FileShare.None, 1 << 20))
            {
                Transfer(file, identity, false, seconds, cpuSeconds);
                file.Flush(true);
            }
            File.Move(tmp, path, true);
        }
        finally { File.Delete(tmp); }
    }

    public (double Seconds, double CpuSeconds) RestoreTraining(string path, string identity)
    {
        if (phase != Phase.Train || step != 0) throw new InvalidOperationException("Restore into a fresh game.");
        using var file = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read, 1 << 20, FileOptions.SequentialScan);
        // Fail closed. A partial or corrupt read must never become playable.
        phase = Phase.Restoring;
        var times = Transfer(file, identity, true, 0, 0);
        phase = Phase.Train;
        return times;
    }

    private (double, double) Transfer(Stream file, string identity, bool reading, double seconds, double cpu)
    {
        using var hash = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
        void Block(Span<byte> bytes)
        {
            if (reading) file.ReadExactly(bytes);
            hash.AppendData(bytes);
            if (!reading) file.Write(bytes);
        }
        Span<byte> header = stackalloc byte[SHA256.HashSizeInBytes + 20];
        byte[] key = SHA256.HashData(System.Text.Encoding.UTF8.GetBytes("np-board-1:" + identity));
        if (!reading)
        {
            key.CopyTo(header);
            BinaryPrimitives.WriteInt32LittleEndian(header[32..], step);
            BinaryPrimitives.WriteDoubleLittleEndian(header[36..], seconds);
            BinaryPrimitives.WriteDoubleLittleEndian(header[44..], cpu);
        }
        Block(header);
        if (!header[..32].SequenceEqual(key))
            throw new InvalidDataException("This checkpoint belongs to a different game or step plan.");
        int saved = BinaryPrimitives.ReadInt32LittleEndian(header[32..]);
        seconds = BinaryPrimitives.ReadDoubleLittleEndian(header[36..]);
        cpu = BinaryPrimitives.ReadDoubleLittleEndian(header[44..]);
        if (saved <= 0 || !double.IsFinite(seconds) || !double.IsFinite(cpu) || seconds < 0 || cpu < 0)
            throw new InvalidDataException("Invalid training step or timer.");

        Action<double[]> transfer = row => Block(MemoryMarshal.AsBytes(row.AsSpan()));
        void VisitPolicy(Policy state)
        {
            foreach (var node in state.Nodes) node.VisitTrainingRows(transfer);
        }
        VisitPolicy(policy);
        foreach (var child in later)
        {
            foreach (var state in child.States) VisitPolicy(state);
            if (child.Rivers == null) continue;
            foreach (var last in child.Rivers)
                foreach (var state in last.States) VisitPolicy(state);
        }

        var checksum = hash.GetHashAndReset();
        if (reading)
        {
            Span<byte> digest = stackalloc byte[SHA256.HashSizeInBytes];
            file.ReadExactly(digest);
            if (!digest.SequenceEqual(checksum) || file.ReadByte() != -1)
                throw new InvalidDataException("Training checkpoint checksum or size mismatch.");
            step = saved;
        }
        else file.Write(checksum);
        return (seconds, cpu);
    }
}
