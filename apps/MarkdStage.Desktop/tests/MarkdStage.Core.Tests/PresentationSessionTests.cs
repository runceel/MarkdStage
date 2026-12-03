using MarkdStage.Core;
using System.Text.Json;

namespace MarkdStage.Core.Tests;

public sealed class PresentationSessionTests
{
    [Fact]
    public void ApplySnapshot_PreservesRuntimeOwnedIndexAndVersions()
    {
        var session = new PresentationSession();
        var snapshot = new PresentationSnapshot(["x", "y"], 1, 42, 9, "a.md", "C:\\deck", new ThemeState("light"));
        session.ApplySnapshot(snapshot);

        Assert.Equal(1, snapshot.Index);
        Assert.Equal("y", snapshot.CurrentMarkdown);
        Assert.Equal(9, snapshot.DeckVersion);
        Assert.Equal(42, snapshot.Version);
        Assert.Same(snapshot, session.GetSnapshot());
    }

    [Fact]
    public void DocumentFormatSurvivesHostSnapshotDeserialization()
    {
        using var payload = JsonDocument.Parse(
            """{"slides":["# Report"],"index":0,"version":1,"deckVersion":1,"sourcePath":"document.md","workspaceRoot":"C:\\deck","theme":{"name":"light"},"titles":["Report"],"notes":[""],"revealTotals":[0],"format":"document"}""");
        var snapshot = payload.RootElement.Deserialize<PresentationSnapshot>(
            new JsonSerializerOptions { PropertyNameCaseInsensitive = true })!;

        var session = new PresentationSession();
        session.ApplySnapshot(snapshot);

        Assert.True(session.GetSnapshot().IsDocument);
        Assert.Equal("document", session.GetSnapshot().Format);
    }

    [Fact]
    public async Task Navigate_ForwardsIntentWithoutMutatingSnapshot()
    {
        var session = new PresentationSession();
        var snapshot = new PresentationSnapshot(["a", "b"], 0, 1, 1, "a.md", "C:\\deck", new ThemeState("dark"));
        session.ApplySnapshot(snapshot);
        int? requestedIndex = null;
        int? requestedDelta = null;
        string? requestedAction = null;
        session.Navigate = (index, delta, action) =>
        {
            requestedIndex = index;
            requestedDelta = delta;
            requestedAction = action;
            return Task.FromResult(true);
        };
        Assert.True(await session.NavigateByAsync(1));
        Assert.Null(requestedIndex);
        Assert.Equal(1, requestedDelta);
        Assert.Null(requestedAction);
        Assert.True(await session.AdvanceAsync(-1));
        Assert.Null(requestedIndex);
        Assert.Null(requestedDelta);
        Assert.Equal("rewind", requestedAction);
        Assert.True(await session.NavigateToAsync(20));
        Assert.Equal(20, requestedIndex);
        Assert.Null(requestedDelta);
        Assert.Null(requestedAction);
        Assert.Same(snapshot, session.GetSnapshot());
    }
}
