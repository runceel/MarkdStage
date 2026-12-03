using System.Text.Json;
using MarkdStage.Cli;

namespace MarkdStage.Core.Tests;

public sealed class HostCommandsTests : IDisposable
{
    private readonly string root = Path.Combine(AppContext.BaseDirectory, ".cli-test-" + Guid.NewGuid().ToString("N"));
    public HostCommandsTests()
    {
        Directory.CreateDirectory(Path.Combine(root, "CliData"));
        File.WriteAllText(Path.Combine(root, "CliData", "commands.json"), JsonSerializer.Serialize(new
        {
            version = "4.0.0",
            guides = new Dictionary<string, string>
            {
                ["overview"] = "日本語 — Markdown",
                ["adaptive-cards"] = "# Adaptive Cards\n\n```adaptive-card\n",
            },
            skills = new Dictionary<string, Dictionary<string, string>>
            {
                ["codex"] = new() { ["SKILL.md"] = "# MarkdStage\n", ["references/overview.md"] = "Guide\n" }
            }
        }));
    }

    [Fact]
    public async Task HelpWorksWithoutPackageData()
    {
        var writer = new StringWriter();
        Assert.Equal(0, await HostCommands.RunAsync(CliArguments.Parse(["help"]), "missing-package", writer, CancellationToken.None));
        Assert.Contains("--workspace", writer.ToString());
    }

    [Fact]
    public async Task GuidePreservesUnicodeWithoutJavaScript()
    {
        var writer = new StringWriter();
        await HostCommands.RunAsync(CliArguments.Parse(["guide", "--json"]), root, writer, CancellationToken.None);
        using var report = JsonDocument.Parse(writer.ToString());
        Assert.Equal("日本語 — Markdown", report.RootElement.GetProperty("content").GetString());
    }

    [Fact]
    public async Task AdaptiveCardsGuideIsAvailableWithoutJavaScript()
    {
        var writer = new StringWriter();
        Assert.Equal(0, await HostCommands.RunAsync(
            CliArguments.Parse(["guide", "adaptive-cards", "--json"]), root, writer, CancellationToken.None));
        using var report = JsonDocument.Parse(writer.ToString());
        Assert.Equal("adaptive-cards", report.RootElement.GetProperty("topic").GetString());
        Assert.Equal("# Adaptive Cards\n\n```adaptive-card\n", report.RootElement.GetProperty("content").GetString());
        Assert.Contains("adaptive-cards", HostCommands.Help("guide"));
        Assert.Contains("adaptive-cards", HostCommands.Help(null));
    }

    [Fact]
    public void HelpDescribesDocumentModeAndStaleSkillRefresh()
    {
        var help = HostCommands.Help(null);
        Assert.Contains("Front matter format: document selects an A4 portrait document", help);
        Assert.Contains("export writes paginated A4 PDF only", help);
        Assert.Contains("fail with unsupported_for_document (exit 2)", help);
        Assert.Contains("presenter view is unavailable for documents", help);
        Assert.Contains("skill check exits 5 for stale skills", help);
        Assert.Contains("untouched unless --force", help);
    }

    [Fact]
    public async Task SkillUsesCurrentDirectoryByDefault()
    {
        Assert.Equal(0, await HostCommands.RunAsync(
            CliArguments.Parse(["skill", "install", "--target", "codex"]),
            root, new StringWriter(), CancellationToken.None, root));
        Assert.Equal("# MarkdStage\n", File.ReadAllText(
            Path.Combine(root, ".agents", "skills", "markdstage", "SKILL.md")));
    }

    [Fact]
    public async Task SkillCheckDoesNotWriteAndInstallPreservesLocalEdits()
    {
        async Task<int> Run(params string[] arguments) => await HostCommands.RunAsync(
            CliArguments.Parse(["skill", .. arguments, "--target", "codex", "--root", root]),
            root, new StringWriter(), CancellationToken.None);
        Assert.Equal(5, await Run("check"));
        var path = Path.Combine(root, ".agents", "skills", "markdstage", "SKILL.md");
        Assert.False(File.Exists(path));
        Assert.Equal(0, await Run("install"));
        Assert.Equal(0, await Run("check"));
        File.WriteAllText(path, "local edits");
        Assert.Equal(5, await Run("install"));
        Assert.Equal("local edits", File.ReadAllText(path));
        Assert.Equal(0, await Run("install", "--force"));
        Assert.Equal("# MarkdStage\n", File.ReadAllText(path));
    }

    [Fact]
    public async Task SkillRejectsLinkedParent()
    {
        var link = Path.Combine(root, ".agents");
        var destination = Path.Combine(root, "linked");
        Directory.CreateDirectory(destination);
        try { Directory.CreateSymbolicLink(link, destination); }
        catch (UnauthorizedAccessException) { return; }
        catch (PlatformNotSupportedException) { return; }
        var error = await Assert.ThrowsAsync<CliException>(() => HostCommands.RunAsync(
            CliArguments.Parse(["skill", "install", "--target", "codex", "--root", root]),
            root, new StringWriter(), CancellationToken.None));
        Assert.Equal("path_outside_workspace", error.Code);
        Assert.Empty(Directory.EnumerateFileSystemEntries(destination));
    }

    public void Dispose() => Directory.Delete(root, true);
}
