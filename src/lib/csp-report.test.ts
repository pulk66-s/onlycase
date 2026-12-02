import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { bootScripts, inlineScriptHashes, REACT_SHELL_SCRIPTS, reportOnlyPolicy } from "./csp";
import { blockedSource, cspLogLine, documentPath, isKnownNoise, KNOWN_SHELL_SCRIPT_STARTS, parseCspReports } from "./csp-report";

describe("parseCspReports", () => {
  it("reads the report-uri format (one violation)", () => {
    const body = JSON.stringify({
      "csp-report": {
        "document-uri": "https://onlycase.fr/aide?reset=SECRETTOKEN#x",
        "violated-directive": "script-src-elem",
        "effective-directive": "script-src-elem",
        "blocked-uri": "inline",
        "script-sample": "alert(document.cookie)",
        disposition: "report",
      },
    });
    expect(parseCspReports(body)).toEqual([{ directive: "script-src-elem", blocked: "inline", path: "/aide", disposition: "report" }]);
  });

  it("reads the report-to format (a batch), keeping only CSP violations", () => {
    const body = JSON.stringify([
      { type: "csp-violation", url: "https://onlycase.fr/", body: { documentURL: "https://onlycase.fr/creators/lena?ref=AB12", effectiveDirective: "img-src", blockedURL: "https://evil.example:8443/pixel.gif?c=SECRET", disposition: "enforce" } },
      { type: "deprecation", url: "https://onlycase.fr/", body: { id: "x" } },
      { type: "csp-violation", url: "https://onlycase.fr/", body: { documentURL: "https://onlycase.fr/", effectiveDirective: "script-src", blockedURL: "eval" } },
    ]);
    expect(parseCspReports(body)).toEqual([
      { directive: "img-src", blocked: "https://evil.example:8443", path: "/creators/lena", disposition: "enforce" },
      { directive: "script-src", blocked: "eval", path: "/", disposition: "report" },
    ]);
  });

  it("names React's known shell script (by its sample) instead of a bare inline, never logging the sample", () => {
    const report = (sample: string) => JSON.stringify({ "csp-report": { "document-uri": "https://onlycase.fr/fr/aide", "effective-directive": "script-src-elem", "blocked-uri": "inline", "script-sample": sample } });
    expect(parseCspReports(report("$RB=[];$RV=function(a){$RT=performance")).map(cspLogLine)).toEqual(["[csp] report script-src-elem blocked=inline:react-shell path=/fr/aide"]);
    expect(parseCspReports(report("alert(1)//$RB=[];$RV=function")).map(cspLogLine)).toEqual(["[csp] report script-src-elem blocked=inline path=/fr/aide"]);
    const batch = JSON.stringify([{ type: "csp-violation", body: { documentURL: "https://onlycase.fr/", effectiveDirective: "script-src-elem", blockedURL: "inline", sample: "$RB=[];$RV=function(a)" } }]);
    expect(parseCspReports(batch)[0].blocked).toBe("inline:react-shell");
    // Next's shell scripts under a missing or stale nonce (regenerated shell, static 404 page).
    for (const s of ['self.__next_f.push([1,"1:\\"$Sreact.fr', "(self.__next_f=self.__next_f||[]).push(", '(globalThis["TURBOPACK"] || (globalThis']) {
      expect([s, parseCspReports(report(s))[0].blocked]).toEqual([s, "inline:next-shell"]);
    }
    const [known, other] = [parseCspReports(report("$RB=[];$RV=function"))[0], parseCspReports(report("x"))[0]];
    expect([isKnownNoise(known), isKnownNoise(other)]).toEqual([true, false]);
    expect(KNOWN_SHELL_SCRIPT_STARTS.every((k) => k.start.length <= 40)).toBe(true);
  });

  it("ignores what is not a report", () => {
    for (const body of ["", "not json", "null", "42", '"x"', "{}", '{"csp-report": "x"}', "[1, null, {}]"]) expect(parseCspReports(body)).toEqual([]);
  });
});

describe("redaction", () => {
  it("keeps only the origin of a blocked URL, the scheme of data:/blob:, keywords as is", () => {
    expect(blockedSource("https://cdn.example/a/b.js?token=SECRET")).toBe("https://cdn.example");
    expect(blockedSource("wss://x.example/socket?t=1")).toBe("wss://x.example");
    expect(blockedSource("data:image/png;base64,AAAA")).toBe("data:");
    expect(blockedSource("blob:https://onlycase.fr/1234-5678")).toBe("blob:");
    expect(blockedSource("inline")).toBe("inline");
    expect(blockedSource("trusted-types-sink")).toBe("trusted-types-sink");
    expect(blockedSource("not a url")).toBe("invalid");
    expect(blockedSource(undefined)).toBe("none");
    expect(blockedSource({ x: 1 })).toBe("none");
  });

  it("keeps only the path of the document, tokens in it masked", () => {
    expect(documentPath("https://onlycase.fr/?reset=SECRET&email=a@b.c")).toBe("/");
    expect(documentPath("https://onlycase.fr/creators/lena#top")).toBe("/creators/lena");
    expect(documentPath("https://onlycase.fr/x/9f8e7d6c5b4a39281706/y")).toBe("/x/:id/y");
    expect(documentPath("https://onlycase.fr/" + "a".repeat(500))).toBe("/:id");
    expect(documentPath("https://onlycase.fr/x/" + "a/".repeat(80))).toHaveLength(121);
    expect(documentPath("https://onlycase.fr/reset/abcdefghijklmnop%20qrs/x")).toBe("/reset/:id/x");
    expect(documentPath("https://onlycase.fr/t/eyJh.eyJz.sig/x")).toBe("/t/:id/x");
    expect(documentPath("https://onlycase.fr/legal/cgu")).toBe("/legal/cgu");
    expect(documentPath("about:blank")).toBe("about:");
    expect(documentPath(42)).toBe("none");
  });

  it("logs one compact line, without the sample, query or any injected text", () => {
    const [v] = parseCspReports(JSON.stringify({
      "csp-report": { "document-uri": "https://onlycase.fr/aide\n[csp] fake line?t=SECRET", "effective-directive": "script-src\n x", "blocked-uri": "https://a.example/s.js?k=SECRET", "script-sample": "SAMPLE" },
    }));
    const line = cspLogLine(v);
    expect(line).toBe("[csp] report script-src blocked=https://a.example path=/:id");
    expect(line).not.toMatch(/SECRET|SAMPLE|\n/);
  });
});

describe("reportOnlyPolicy", () => {
  it("is strict on scripts: files from 'self', inline only with the nonce or a known hash, no 'unsafe-inline'; 'unsafe-eval' only in dev", () => {
    const p = reportOnlyPolicy("abc", false);
    const script = p.split("; ").find((d) => d.startsWith("script-src "))!;
    expect(script).toBe(`script-src 'self' 'nonce-abc' ${inlineScriptHashes().join(" ")} 'report-sample'`);
    expect(inlineScriptHashes()).toEqual([
      "'sha256-mFARFEV88X016fvRzG1yuCuEOsT7oVO3azSGSBSP8s8='",
      "'sha256-mbd4nsV+Z+9Ta/wkB+TF9ZWokmpOD482JyomxrZWjUM='",
      // React's timing script, as measured in the static shells of the production build.
      "'sha256-7mu4H06fwDCjmnxxr/xNHyuQC6pLTHr4M2E4jXw5WZs='",
    ]);
    expect(reportOnlyPolicy("abc", true)).toContain("'unsafe-eval'");
    for (const d of ["object-src 'none'", "base-uri 'self'", "frame-ancestors 'none'", "form-action 'self'", "script-src-attr 'none'"]) expect(p).toContain(d);
  });

  it("hashes the boot scripts exactly as the layouts write them", () => {
    // If a layout changes how it builds its inline script, bootScriptHashes must follow.
    expect(readFileSync("src/app/[lang]/layout.tsx", "utf8")).toContain("<script dangerouslySetInnerHTML={{ __html: themeBootScript() + `;${uiBootScript()}` }} />");
    expect(readFileSync("src/app/global-not-found.tsx", "utf8")).toContain("<script dangerouslySetInnerHTML={{ __html: themeBootScript() }} />");
    expect(bootScripts()).toHaveLength(2);
  });

  it("hashes React's shell scripts as the bundled react-dom writes them (update after a React upgrade)", () => {
    const fizz = readFileSync("node_modules/next/dist/compiled/react-dom-experimental/cjs/react-dom-server.node.production.js", "utf8");
    // The exact string, trailing `;` included: any change to it in React fails here.
    for (const s of REACT_SHELL_SCRIPTS) expect(fizz).toContain(JSON.stringify(s).slice(1, -1));
  });
});
