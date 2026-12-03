using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using MarkdStage.Core;
using MarkdStageApp.Services;

namespace MarkdStage.Core.Tests;

public sealed class PresentationServerTests
{
    [Fact]
    public async Task ImagePolicyAllowsLocalExportArtworkWithoutAllowingBlobScripts()
    {
        await using var server = new PresentationServer(new PresentationSession(), () => false);
        await server.StartAsync();
        using var client = new HttpClient { BaseAddress = server.BaseUri };
        using var response = await client.GetAsync("");
        response.EnsureSuccessStatusCode();
        var policy = response.Headers.GetValues("Content-Security-Policy").Single();
        var directives = policy.Split(';', StringSplitOptions.TrimEntries | StringSplitOptions.RemoveEmptyEntries)
            .Select(directive => directive.Split(' ', StringSplitOptions.RemoveEmptyEntries))
            .ToDictionary(parts => parts[0], parts => parts[1..]);
        Assert.Contains("blob:", directives["img-src"]);
        Assert.Contains("data:", directives["img-src"]);
        Assert.DoesNotContain("*", directives["img-src"]);
        Assert.DoesNotContain("blob:", directives["script-src"]);
        Assert.DoesNotContain("'unsafe-inline'", directives["script-src"]);
        Assert.Equal(["'self'", "https://workspace.markdstage.invalid"], directives["connect-src"]);
        Assert.Equal(["'none'"], directives["object-src"]);
    }

    [WindowsFact]
    public async Task ApplicationStateUsesSharedRendererAndPresenterRoutes()
    {
        var session = new PresentationSession();
        session.ApplySnapshot(new PresentationSnapshot(
            ["# Slide"], 0, 1, 1, "slides.md", Directory.GetCurrentDirectory(), new ThemeState("dark")));
        var running = false;
        var opened = 0;
        var closed = 0;
        await using var server = new PresentationServer(
            session,
            () => running,
            openPresenter: () =>
            {
                var alreadyRunning = running;
                running = true;
                opened++;
                return Task.FromResult(alreadyRunning);
            },
            closePresenter: () =>
            {
                running = false;
                closed++;
                return Task.CompletedTask;
            },
            exportDeck: (_, _, _) => Task.FromResult(
                JsonSerializer.SerializeToElement(new { ok = true })));
        await server.StartAsync();
        using var client = new HttpClient { BaseAddress = server.BaseUri };

        using (var state = JsonDocument.Parse(await client.GetStringAsync("state")))
        {
            Assert.Equal("slides", state.RootElement.GetProperty("format").GetString());
            Assert.True(state.RootElement.GetProperty("presenterViewAvailable").GetBoolean());
            Assert.True(state.RootElement.GetProperty("presenterWindowAvailable").GetBoolean());
            Assert.False(state.RootElement.GetProperty("markdownImportAvailable").GetBoolean());
            Assert.True(state.RootElement.GetProperty("pdfExportAvailable").GetBoolean());
            Assert.True(state.RootElement.GetProperty("pptxExportAvailable").GetBoolean());
        }

        using var openedResponse = await client.PostAsync("present", null);
        Assert.Equal(HttpStatusCode.OK, openedResponse.StatusCode);
        Assert.False((await openedResponse.Content.ReadFromJsonAsync<JsonElement>())
            .GetProperty("alreadyRunning").GetBoolean());
        Assert.Equal(1, opened);

        using var closedResponse = await client.DeleteAsync("present");
        Assert.Equal(HttpStatusCode.OK, closedResponse.StatusCode);
        Assert.Equal(1, closed);
    }

    [WindowsFact]
    public async Task DocumentStatePreservesFormatAcrossSlideTransitions()
    {
        var session = new PresentationSession();
        await using var server = new PresentationServer(
            session, () => false,
            exportDeck: (_, _, _) => Task.FromResult(
                JsonSerializer.SerializeToElement(new { ok = true })));
        await server.StartAsync();
        using var client = new HttpClient { BaseAddress = server.BaseUri };

        foreach (var format in new[] { "slides", "document", "slides" })
        {
            var markdown = format == "document"
                ? "---\nformat: document\n---\n# Report\n\n---\n\nAfter the rule."
                : "# Slide";
            session.ApplySnapshot(new PresentationSnapshot(
                [markdown], 0, 1, 1, "report.md", Directory.GetCurrentDirectory(),
                new ThemeState("dark")) { Format = format });
            using var state = JsonDocument.Parse(await client.GetStringAsync("state"));
            Assert.Equal(format, state.RootElement.GetProperty("format").GetString());
            Assert.Equal(markdown, state.RootElement.GetProperty("markdown").GetString());
            Assert.Equal(1, state.RootElement.GetProperty("total").GetInt32());
            Assert.True(state.RootElement.GetProperty("pdfExportAvailable").GetBoolean());
            Assert.Equal(format == "slides",
                state.RootElement.GetProperty("pptxExportAvailable").GetBoolean());
        }
    }

    [WindowsFact]
    public async Task HeadlessCliOpensOnlyExternalHttpLinksFromSameOrigin()
    {
        var opened = new List<Uri>();
        await using var server = new PresentationServer(new PresentationSession(), () => false,
            openExternal: uri =>
            {
                opened.Add(uri);
                return Task.CompletedTask;
            });
        await server.StartAsync();
        using var client = new HttpClient { BaseAddress = server.BaseUri };
        using var state = JsonDocument.Parse(await client.GetStringAsync("state"));
        Assert.True(state.RootElement.GetProperty("externalLinkAvailable").GetBoolean());

        using var absentOrigin = await client.PostAsJsonAsync("open-external",
            new { url = "https://example.com/" });
        Assert.Equal(HttpStatusCode.Forbidden, absentOrigin.StatusCode);

        using var foreignOrigin = new HttpRequestMessage(HttpMethod.Post, "open-external")
        {
            Content = JsonContent.Create(new { url = "https://example.com/" }),
        };
        foreignOrigin.Headers.TryAddWithoutValidation("Origin", "https://attacker.invalid");
        using var forbidden = await client.SendAsync(foreignOrigin);
        Assert.Equal(HttpStatusCode.Forbidden, forbidden.StatusCode);

        using var wrongContentType = new HttpRequestMessage(HttpMethod.Post, "open-external")
        {
            Content = new StringContent("{\"url\":\"https://example.com/\"}"),
        };
        wrongContentType.Headers.TryAddWithoutValidation("Origin", server.BaseUri!.GetLeftPart(UriPartial.Authority));
        using var rejectedType = await client.SendAsync(wrongContentType);
        Assert.Equal(HttpStatusCode.Forbidden, rejectedType.StatusCode);

        async Task<HttpResponseMessage> SendAsync(string url)
        {
            using var request = new HttpRequestMessage(HttpMethod.Post, "open-external")
            {
                Content = JsonContent.Create(new { url }),
            };
            request.Headers.TryAddWithoutValidation("Origin", server.BaseUri!.GetLeftPart(UriPartial.Authority));
            return await client.SendAsync(request);
        }

        foreach (var url in new[]
        {
            server.BaseUri!.AbsoluteUri, "javascript:alert(1)", "file:///C:/test",
            "https://user:password@example.com/", "https://example.com/" + new string('x', 2048),
        })
        {
            using var rejected = await SendAsync(url);
            Assert.Equal(HttpStatusCode.BadRequest, rejected.StatusCode);
        }
        using var accepted = await SendAsync("https://example.com/path?x=1");
        Assert.Equal(HttpStatusCode.OK, accepted.StatusCode);
        Assert.Equal("https://example.com/path?x=1", Assert.Single(opened).AbsoluteUri);
    }

    [WindowsFact]
    public async Task HeadlessCliReportsBrowserLaunchFailure()
    {
        await using var server = new PresentationServer(new PresentationSession(), () => false,
            openExternal: _ => throw new InvalidOperationException("Browser unavailable"));
        await server.StartAsync();
        using var client = new HttpClient { BaseAddress = server.BaseUri };
        using var request = new HttpRequestMessage(HttpMethod.Post, "open-external")
        {
            Content = JsonContent.Create(new { url = "https://example.com/" }),
        };
        request.Headers.TryAddWithoutValidation("Origin", server.BaseUri!.GetLeftPart(UriPartial.Authority));
        using var response = await client.SendAsync(request);
        Assert.Equal(HttpStatusCode.InternalServerError, response.StatusCode);
        Assert.Equal("external_launch_failed",
            (await response.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("error").GetString());

        await using var desktopServer = new PresentationServer(new PresentationSession(), () => false);
        await desktopServer.StartAsync();
        using var desktopClient = new HttpClient { BaseAddress = desktopServer.BaseUri };
        using var state = JsonDocument.Parse(await desktopClient.GetStringAsync("state"));
        Assert.False(state.RootElement.GetProperty("externalLinkAvailable").GetBoolean());
        using var unavailable = await desktopClient.PostAsJsonAsync("open-external",
            new { url = "https://example.com/" });
        Assert.Equal(HttpStatusCode.NotFound, unavailable.StatusCode);
    }

    [WindowsFact]
    public async Task HeadlessCliOpensOnlyExistingWorkspaceExportsFromSameOrigin()
    {
        var root = Directory.CreateTempSubdirectory("markdstage-open-export").FullName;
        try
        {
            await File.WriteAllTextAsync(Path.Combine(root, "slides.pdf"), "%PDF-");
            await File.WriteAllTextAsync(Path.Combine(root, "notes.txt"), "text");
            var session = new PresentationSession();
            session.ApplySnapshot(new PresentationSnapshot(
                ["# Slide"], 0, 1, 1, Path.Combine(root, "slides.md"), root, new ThemeState("dark")));
            var opened = new List<string>();
            await using var server = new PresentationServer(session, () => false,
                openExportFile: file =>
                {
                    opened.Add(file);
                    return Task.CompletedTask;
                });
            await server.StartAsync();
            using var client = new HttpClient { BaseAddress = server.BaseUri };

            async Task<HttpResponseMessage> SendAsync(string path, string? origin)
            {
                using var request = new HttpRequestMessage(HttpMethod.Post, "open-export")
                {
                    Content = JsonContent.Create(new { path }),
                };
                if (origin is not null) request.Headers.TryAddWithoutValidation("Origin", origin);
                return await client.SendAsync(request);
            }

            var origin = server.BaseUri!.GetLeftPart(UriPartial.Authority);
            using (var absent = await SendAsync("slides.pdf", null))
                Assert.Equal(HttpStatusCode.Forbidden, absent.StatusCode);
            using (var foreign = await SendAsync("slides.pdf", "https://attacker.invalid"))
                Assert.Equal(HttpStatusCode.Forbidden, foreign.StatusCode);
            foreach (var invalid in new[] { "", "notes.txt", "../outside.pdf", "missing.pdf" })
            {
                using var rejected = await SendAsync(invalid, origin);
                Assert.Equal(HttpStatusCode.BadRequest, rejected.StatusCode);
            }
            Assert.Empty(opened);

            using var accepted = await SendAsync("slides.pdf", origin);
            Assert.Equal(HttpStatusCode.OK, accepted.StatusCode);
            Assert.Equal(
                Path.GetFullPath(Path.Combine(root, "slides.pdf")),
                Path.GetFullPath(Assert.Single(opened)),
                ignoreCase: true);
        }
        finally
        {
            Directory.Delete(root, recursive: true);
        }
    }

    [WindowsFact]
    public async Task OpenExportIsUnavailableWithoutAHostLauncher()
    {
        await using var server = new PresentationServer(new PresentationSession(), () => false);
        await server.StartAsync();
        using var client = new HttpClient { BaseAddress = server.BaseUri };
        using var request = new HttpRequestMessage(HttpMethod.Post, "open-export")
        {
            Content = JsonContent.Create(new { path = "slides.pdf" }),
        };
        request.Headers.TryAddWithoutValidation("Origin", server.BaseUri!.GetLeftPart(UriPartial.Authority));
        using var response = await client.SendAsync(request);
        Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
    }

    [WindowsFact]
    public async Task PresenterRoutesReturnStructuredFailures()
    {
        var session = new PresentationSession();
        session.ApplySnapshot(new PresentationSnapshot(
            ["# Slide"], 0, 1, 1, "slides.md", Directory.GetCurrentDirectory(), new ThemeState("dark")));
        await using var server = new PresentationServer(
            session,
            () => false,
            openPresenter: () => throw new InvalidOperationException("UI dispatcher unavailable."),
            closePresenter: () => throw new IOException("Presenter window could not close."));
        await server.StartAsync();
        using var client = new HttpClient { BaseAddress = server.BaseUri };

        using var openResponse = await client.PostAsync("present", null);
        Assert.Equal(HttpStatusCode.InternalServerError, openResponse.StatusCode);
        var openBody = await openResponse.Content.ReadFromJsonAsync<JsonElement>();
        Assert.False(openBody.GetProperty("ok").GetBoolean());
        Assert.Equal("presenter_launch_failed", openBody.GetProperty("error").GetString());
        Assert.Equal("UI dispatcher unavailable.", openBody.GetProperty("message").GetString());

        using var closeResponse = await client.DeleteAsync("present");
        Assert.Equal(HttpStatusCode.InternalServerError, closeResponse.StatusCode);
        var closeBody = await closeResponse.Content.ReadFromJsonAsync<JsonElement>();
        Assert.False(closeBody.GetProperty("ok").GetBoolean());
        Assert.Equal("presenter_close_failed", closeBody.GetProperty("error").GetString());
        Assert.Equal("Presenter window could not close.", closeBody.GetProperty("message").GetString());
    }

    [WindowsFact]
    public async Task ExportRoutesUseSourceBasedOutputs()
    {
        var root = CreateTestWorkspace();
        try
        {
            var sourcePath = Path.Combine(root, "quarterly.deck.md");
            await File.WriteAllTextAsync(sourcePath, "# Deck");
            var session = SourceBackedSession(sourcePath, root, "# Deck");
            var fallbackRequested = false;
            await using var server = new PresentationServer(
                session,
                () => false,
                exportDeck: (format, fallback, _) =>
                {
                    fallbackRequested = fallback;
                    return Task.FromResult(JsonSerializer.SerializeToElement(new
                    {
                        ok = true,
                        format,
                        path = Path.ChangeExtension(sourcePath, $".{format}"),
                        total = 1,
                        theme = "dark",
                        bytes = 4,
                    }));
                });
            await server.StartAsync();
            using var client = new HttpClient { BaseAddress = server.BaseUri };

            using var pdf = await client.PostAsync("export", null);
            Assert.Equal(HttpStatusCode.OK, pdf.StatusCode);
            var pdfBody = await pdf.Content.ReadFromJsonAsync<JsonElement>();
            Assert.Equal("pdf", pdfBody.GetProperty("format").GetString());
            Assert.Equal(
                Path.Combine(root, "quarterly.deck.pdf"),
                pdfBody.GetProperty("path").GetString());

            using var pptx = await client.PostAsJsonAsync("export-pptx", new
            {
                mermaidImageFallback = true,
            });
            Assert.Equal(HttpStatusCode.OK, pptx.StatusCode);
            var pptxBody = await pptx.Content.ReadFromJsonAsync<JsonElement>();
            Assert.Equal("pptx", pptxBody.GetProperty("format").GetString());
            Assert.True(fallbackRequested);
        }
        finally
        {
            Directory.Delete(root, recursive: true);
        }
    }

    [WindowsFact]
    public async Task SourceBackedDeckOpensEditorAndSavesExistingFence()
    {
        var root = CreateTestWorkspace();
        try
        {
            const string originalSource =
                """
                {
                  "version": 1,
                  "title": "Before",
                  "canvas": { "width": 800, "height": 450 },
                  "elements": []
                }
                """;
            var markdown = $"# Diagram\r\n\r\n```architecture\r\n{originalSource.Replace("\n", "\r\n")}\r\n```\r\n";
            var sourcePath = Path.Combine(root, "slides.md");
            await File.WriteAllTextAsync(sourcePath, markdown);
            var session = SourceBackedSession(sourcePath, root, markdown);
            var reloaded = 0;
            await using var server = new PresentationServer(
                session, () => false, reloadSource: () =>
                {
                    reloaded++;
                    return Task.CompletedTask;
                });
            await server.StartAsync();
            using var client = new HttpClient { BaseAddress = server.BaseUri };

            using (var state = JsonDocument.Parse(await client.GetStringAsync("state")))
            {
                Assert.True(state.RootElement.GetProperty("architectureEditAvailable").GetBoolean());
                Assert.True(state.RootElement.GetProperty("architectureDetailedEdit").GetBoolean());
                Assert.Equal("window", state.RootElement.GetProperty("architectureDetailedEditTarget").GetString());
            }

            var editorUri = await OpenEditorAsync(client);
            Assert.Equal(HttpStatusCode.OK, (await client.GetAsync(editorUri)).StatusCode);
            Assert.Equal(
                "text/javascript",
                (await client.GetAsync(editorUri + "editor/editor.js")).Content.Headers.ContentType?.MediaType);
            using var editorState = JsonDocument.Parse(await client.GetStringAsync(editorUri + "state"));
            var generation = editorState.RootElement.GetProperty("generation").GetInt32();
            const string changedSource =
                """
                {
                  "version": 1,
                  "title": "After",
                  "canvas": { "width": 800, "height": 450 },
                  "elements": []
                }
                """;
            using var draft = await client.PostAsJsonAsync(editorUri + "draft", new
            {
                source = changedSource,
                generation,
                revision = 1,
            });
            Assert.Equal(HttpStatusCode.OK, draft.StatusCode);
            using var save = await client.PostAsJsonAsync(editorUri + "save", new
            {
                generation,
                revision = 1,
            });
            Assert.Equal(HttpStatusCode.OK, save.StatusCode);
            Assert.Equal(1, reloaded);

            var saved = await File.ReadAllTextAsync(sourcePath);
            Assert.Contains("\"title\": \"After\"", saved);
            Assert.DoesNotContain("\"title\": \"Before\"", saved);
            Assert.StartsWith("# Diagram\r\n\r\n```architecture\r\n", saved);
        }
        finally
        {
            Directory.Delete(root, recursive: true);
        }
    }

    [WindowsFact]
    public async Task EditorSaveRejectsExternalSourceChange()
    {
        var root = CreateTestWorkspace();
        try
        {
            const string source =
                """
                {
                  "version": 1,
                  "title": "Original",
                  "canvas": { "width": 800, "height": 450 },
                  "elements": []
                }
                """;
            var markdown = $"# Diagram\n\n```architecture\n{source}\n```\n";
            var sourcePath = Path.Combine(root, "slides.md");
            await File.WriteAllTextAsync(sourcePath, markdown);
            var session = SourceBackedSession(sourcePath, root, markdown);
            await using var server = new PresentationServer(session, () => false);
            await server.StartAsync();
            using var client = new HttpClient { BaseAddress = server.BaseUri };

            var editorUri = await OpenEditorAsync(client);
            using var editorState = JsonDocument.Parse(await client.GetStringAsync(editorUri + "state"));
            var generation = editorState.RootElement.GetProperty("generation").GetInt32();
            var changedSource = source.Replace("Original", "Draft", StringComparison.Ordinal);
            using var draft = await client.PostAsJsonAsync(editorUri + "draft", new
            {
                source = changedSource,
                generation,
                revision = 1,
            });
            Assert.Equal(HttpStatusCode.OK, draft.StatusCode);

            var external = markdown.Replace("# Diagram", "# Externally changed", StringComparison.Ordinal);
            await File.WriteAllTextAsync(sourcePath, external);
            using var save = await client.PostAsJsonAsync(editorUri + "save", new
            {
                generation,
                revision = 1,
            });
            Assert.Equal(HttpStatusCode.Conflict, save.StatusCode);
            var body = await save.Content.ReadFromJsonAsync<JsonElement>();
            Assert.Equal("source_changed", body.GetProperty("error").GetString());
            Assert.Equal(external, await File.ReadAllTextAsync(sourcePath));
        }
        finally
        {
            Directory.Delete(root, recursive: true);
        }
    }

    private static PresentationSession SourceBackedSession(string sourcePath, string root, string markdown)
    {
        var session = new PresentationSession();
        session.ApplySnapshot(new PresentationSnapshot(
            [markdown], 0, 1, 1, sourcePath, root, new ThemeState("dark")));
        return session;
    }

    [Fact]
    public async Task HostTargetDelegatesArchitectureEditorOpening()
    {
        var root = CreateTestWorkspace();
        try
        {
            var source = """
                {
                  "version": 1,
                  "elements": [
                    { "type": "node", "id": "n1", "x": 80, "y": 80, "width": 240, "height": 120, "text": "Host" }
                  ]
                }
                """;
            var markdown = $"# Diagram\n\n```architecture\n{source}\n```\n";
            var sourcePath = Path.Combine(root, "slides.md");
            await File.WriteAllTextAsync(sourcePath, markdown);
            Uri? opened = null;
            await using var server = new PresentationServer(
                SourceBackedSession(sourcePath, root, markdown),
                () => false,
                architectureEditorTarget: "host",
                openArchitectureEditor: (_, uri) =>
                {
                    opened = uri;
                    return Task.CompletedTask;
                });
            await server.StartAsync();
            using var client = new HttpClient { BaseAddress = server.BaseUri };

            using var response = await client.PostAsJsonAsync("architecture-editor/open", new
            {
                index = 0,
                block = 0,
            });
            Assert.Equal(HttpStatusCode.OK, response.StatusCode);
            var body = await response.Content.ReadFromJsonAsync<JsonElement>();
            Assert.True(body.GetProperty("openedByHost").GetBoolean());
            Assert.NotNull(opened);
            Assert.Equal(server.BaseUri!.Host, opened!.Host);
        }
        finally
        {
            Directory.Delete(root, recursive: true);
        }
    }

    private static async Task<string> OpenEditorAsync(HttpClient client)
    {
        using var response = await client.PostAsJsonAsync("architecture-editor/open", new
        {
            index = 0,
            block = 0,
        });
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var body = await response.Content.ReadFromJsonAsync<JsonElement>();
        var url = new Uri(body.GetProperty("url").GetString()!);
        return url.PathAndQuery[(client.BaseAddress!.AbsolutePath.Length)..];
    }

    private static string CreateTestWorkspace()
    {
        var root = Path.Combine(
            AppContext.BaseDirectory, "ArchitectureEditorTests", Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(root);
        return root;
    }

}
