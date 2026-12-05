using System.Collections.Concurrent;
using System.Net.Sockets;
using System.Text;

namespace Ide.Probe;

// Where events go. To the IDE: one JSON object per line over TCP on this machine (IDE_PROBE_PORT), written by a
// thread of its own so the program never waits on the IDE. The tests give a sink of their own.
public interface IEventSink
{
    void Send(string json);
}

public sealed class Channel : IEventSink
{
    // Beyond this many waiting events new ones are dropped: a slow IDE must not grow the program's memory.
    const int MaxQueued = 100_000;

    readonly BlockingCollection<string> queue = new(new ConcurrentQueue<string>(), MaxQueued);

    Channel(Stream stream)
    {
        var thread = new Thread(() => Pump(stream)) { IsBackground = true, Name = "ide-probe" };
        thread.Start();
    }

    // Null without an IDE to talk to.
    public static Channel? Connect()
    {
        if (!int.TryParse(Environment.GetEnvironmentVariable("IDE_PROBE_PORT"), out var port))
            return null;

        var client = new TcpClient { NoDelay = true };
        if (!client.ConnectAsync("127.0.0.1", port).Wait(TimeSpan.FromSeconds(3)))
            throw new TimeoutException($"no IDE on port {port}");
        return new Channel(client.GetStream());
    }

    public void Send(string json)
    {
        try
        {
            if (!queue.IsAddingCompleted)
                queue.TryAdd(json);
        }
        catch (InvalidOperationException)
        {
            // Completed between the check and the add.
        }
    }

    void Pump(Stream stream)
    {
        var newline = new byte[] { (byte)'\n' };
        try
        {
            foreach (var line in queue.GetConsumingEnumerable())
            {
                stream.Write(Encoding.UTF8.GetBytes(line));
                stream.Write(newline);
                // Whatever came meanwhile goes in the same write.
                while (queue.TryTake(out var next))
                {
                    stream.Write(Encoding.UTF8.GetBytes(next));
                    stream.Write(newline);
                }
                stream.Flush();
            }
        }
        catch (Exception)
        {
            // The IDE went away; the program goes on.
            queue.CompleteAdding();
        }
    }
}
