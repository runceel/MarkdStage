using System.Diagnostics;
using System.Net;
using System.Reflection;
using System.Text.Json;

namespace MarkdStage.Cli.Tests;

public sealed class DocumentPresentationCliTests
{
    [Fact]
    public async Task PresentRejectsDocumentBeforeReadinessAndPreviewStillServesIt()
    {
        var workspace = CreateWorkspace();
        var report = Path.Combine(workspace, "report.md");
        await File.WriteAllTextAsync(report,
            "---\nformat: document\n---\n# Report\n\nA document-format preview check.\n");

        try
        {
            using var present = StartCli(workspace, "present", report);
            try
            {
                var stdoutTask = present.StandardOutput.ReadToEndAsync();
                var stderrTask = present.StandardError.ReadToEndAsync();
                await present.WaitForExitAsync().WaitAsync(TimeSpan.FromSeconds(30));
                var stdout = await stdoutTask;
                var stderr = await stderrTask;

                Assert.Equal(2, present.ExitCode);
                using var result = JsonDocument.Parse(stdout);
                Assert.Equal("unsupported_for_document", result.RootElement.GetProperty("error").GetString());
                Assert.False(result.RootElement.TryGetProperty("url", out _));
                Assert.DoesNotContain("ready", stdout, StringComparison.OrdinalIgnoreCase);
                Assert.Empty(stderr);
            }
            finally
            {
                StopIfRunning(present);
            }

            using var preview = StartCli(workspace, "preview", report);
            try
            {
                var readyJson = await ReadJsonObjectAsync(preview.StandardOutput, TimeSpan.FromSeconds(30));
                using var ready = JsonDocument.Parse(readyJson);
                Assert.True(ready.RootElement.GetProperty("ok").GetBoolean());
                var url = ready.RootElement.GetProperty("url").GetString();
                Assert.False(string.IsNullOrWhiteSpace(url));

                using var http = new HttpClient { Timeout = TimeSpan.FromSeconds(10) };
                using var response = await http.GetAsync(url);
                Assert.Equal(HttpStatusCode.OK, response.StatusCode);
                Assert.Contains("MarkdStage", await response.Content.ReadAsStringAsync());
            }
            finally
            {
                StopIfRunning(preview);
            }
        }
        finally
        {
            Directory.Delete(workspace, recursive: true);
        }
    }

    private static Process StartCli(string workspace, string command, string report)
    {
        var executable = FindCliExecutable();
        var startInfo = new ProcessStartInfo(executable)
        {
            CreateNoWindow = true,
            RedirectStandardError = true,
            RedirectStandardOutput = true,
            UseShellExecute = false,
            WorkingDirectory = workspace,
        };
        foreach (var argument in new[] { command, report, "--no-open", "--json" })
            startInfo.ArgumentList.Add(argument);

        var process = new Process { StartInfo = startInfo };
        if (!process.Start())
            throw new InvalidOperationException("The packaged MarkdStage CLI did not start.");
        return process;
    }

    private static async Task<string> ReadJsonObjectAsync(StreamReader output, TimeSpan timeout)
    {
        var lines = new List<string>();
        while (true)
        {
            var line = await output.ReadLineAsync().WaitAsync(timeout)
                ?? throw new IOException("The CLI exited before publishing preview readiness.");
            lines.Add(line);
            if (line.Trim() == "}")
                return string.Join(Environment.NewLine, lines);
        }
    }

    private static string FindCliExecutable()
    {
        var projectRoot = typeof(DocumentPresentationCliTests).Assembly
            .GetCustomAttributes<AssemblyMetadataAttribute>()
            .Single(attribute => attribute.Key == "NativeCliProjectRoot")
            .Value!;
        var executable = Directory.GetFiles(
                Path.Combine(projectRoot, "bin"),
                "MarkdStageCli.exe",
                SearchOption.AllDirectories)
            .OrderByDescending(File.GetLastWriteTimeUtc)
            .FirstOrDefault();
        return executable ?? throw new FileNotFoundException("Build the packaged MarkdStage CLI before running this test.");
    }

    private static string CreateWorkspace()
    {
        var testRoot = typeof(DocumentPresentationCliTests).Assembly
            .GetCustomAttributes<AssemblyMetadataAttribute>()
            .Single(attribute => attribute.Key == "NativeTestRoot")
            .Value!;
        var workspace = Path.Combine(testRoot, $"document-cli-{Guid.NewGuid():N}");
        Directory.CreateDirectory(workspace);
        return workspace;
    }

    private static void StopIfRunning(Process process)
    {
        if (process.HasExited)
            return;

        process.Kill(entireProcessTree: true);
        process.WaitForExit();
    }
}
