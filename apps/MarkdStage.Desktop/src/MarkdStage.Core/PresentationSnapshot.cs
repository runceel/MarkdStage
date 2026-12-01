namespace MarkdStage.Core;

public sealed record ThemeState(
    string Name,
    string Css = "",
    string MetadataJson = "",
    string AssetRoot = "");

public sealed record PresentationSnapshot(
    IReadOnlyList<string> Slides,
    int Index,
    long Version,
    long DeckVersion,
    string SourcePath,
    string WorkspaceRoot,
    ThemeState Theme)
{
    public IReadOnlyList<string> Titles { get; init; } = [];
    public IReadOnlyList<string> Notes { get; init; } = [];
    public IReadOnlyList<int> RevealTotals { get; init; } = [];
    public int RevealStep { get; init; }
    public int RevealTotal { get; init; }
    // "document" opts into the A4 document flow (ADR 0012); slide-only actions are rejected.
    public string Format { get; init; } = "slides";
    public bool IsDocument => string.Equals(Format, "document", StringComparison.Ordinal);
    public int Total => Slides.Count;

    public string CurrentMarkdown =>
        Total == 0 ? string.Empty : Slides[Math.Clamp(Index, 0, Total - 1)];

    public string MarkdownAtOffset(int offset)
    {
        if (Total == 0)
        {
            return string.Empty;
        }

        var target = Math.Clamp(Index + offset, 0, Total - 1);
        return Slides[target];
    }

    public bool HasNext => Index + 1 < Total;
}
