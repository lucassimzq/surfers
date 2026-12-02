import Foundation

/// How the file viewer shows a file, from its name alone. The same table as the Mac's
/// app/src/shared/file-kinds.ts, so a file looks the same on both.
enum FileKind: Equatable {
    case html, markdown, csv, json, code, text, image, pdf, external

    /// Read as text from the Mac (true), or downloaded as the file itself (false).
    var isText: Bool { [.html, .markdown, .csv, .json, .code, .text].contains(self) }

    private static let byExt: [String: FileKind] = [
        "html": .html, "htm": .html, "xhtml": .html,
        "md": .markdown, "markdown": .markdown, "mdx": .markdown,
        "csv": .csv, "tsv": .csv,
        "json": .json, "jsonc": .json, "geojson": .json,
        "txt": .text, "log": .text, "text": .text,
        "png": .image, "jpg": .image, "jpeg": .image, "gif": .image, "webp": .image, "svg": .image,
        "pdf": .pdf,
    ]
    private static let codeExts = Set(("ts tsx mts cts js jsx mjs cjs css scss less html htm xml vue svelte plist py rb go rs java kt kts swift dart lua "
        + "c h cc cpp cxx hpp hh m mm cs php sh bash zsh fish yml yaml toml ini cfg conf env sql graphql gql mk gradle r jl ex exs erl hs scala clj tf")
        .split(separator: " ").map(String.init))
    private static let codeNames: Set<String> = ["dockerfile", "containerfile", "makefile", "gnumakefile", "gemfile", "rakefile", "podfile", ".env", ".gitignore", ".zshrc", ".bashrc"]
    private static let externalExts = Set(("zip gz tgz bz2 xz 7z rar tar dmg pkg app exe iso doc docx xls xlsx ppt pptx key pages numbers odt ods odp rtf epub "
        + "mp3 m4a wav aac flac ogg mp4 mov m4v avi mkv webm heic heif tif tiff bmp ico psd ai sketch fig ttf otf woff woff2 sqlite db bin wasm")
        .split(separator: " ").map(String.init))

    /// A name it doesn't know is tried as text; if the Mac says it is binary, it is shown as external.
    init(name: String) {
        let base = (name.split(separator: "/").last.map(String.init) ?? name).lowercased()
        if Self.codeNames.contains(base) { self = .code; return }
        let ext = base.lastIndex(of: ".").flatMap { $0 == base.startIndex ? nil : String(base[base.index(after: $0)...]) } ?? ""
        if let k = Self.byExt[ext] { self = k }
        else if Self.codeExts.contains(ext) { self = .code }
        else if Self.externalExts.contains(ext) { self = .external }
        else { self = .text }
    }
}

/// A file's text from the Mac (GET /api/tasks/:id/files/text?colour=1).
struct FileText: Decodable, Equatable {
    let text: String
    let size: Int
    /// Only the first 2 MB are in text.
    let truncated: Bool
    /// Not text after all.
    let binary: Bool
    /// Code only: one line of HTML each, in Review's six colours. Nil when it stays plain.
    var lines: [String]?
}

enum FileFormat {
    /// CSV or TSV rows. Quoted fields with commas, quotes and line breaks are read properly. Same as the Mac.
    static func delimited(_ text: String, separator: Character) -> [[String]] {
        var rows: [[String]] = []
        var row: [String] = []
        var cell = ""
        var quoted = false
        let chars = Array(text)
        var i = 0
        while i < chars.count {
            let ch = chars[i]
            if quoted {
                if ch == "\"", i + 1 < chars.count, chars[i + 1] == "\"" { cell.append("\""); i += 1 }
                else if ch == "\"" { quoted = false }
                else { cell.append(ch) }
            } else if ch == "\"", cell.isEmpty { quoted = true }
            else if ch == separator { row.append(cell); cell = "" }
            else if ch == "\n" || ch == "\r" || ch == "\r\n" {
                if ch == "\r", i + 1 < chars.count, chars[i + 1] == "\n" { i += 1 }
                row.append(cell); rows.append(row); row = []; cell = ""
            } else { cell.append(ch) }
            i += 1
        }
        if !cell.isEmpty || !row.isEmpty { row.append(cell); rows.append(row) }
        return rows
    }

    /// One coloured line from the Mac: runs of text, each with a colour kind ("kw", "str", "num", "fn", "type", "com") or nil.
    /// The Mac sends only <span class="sx-…"> and four entities, so anything else is read as text.
    static func colourRuns(_ html: String) -> [(text: String, kind: String?)] {
        var out: [(text: String, kind: String?)] = []
        var rest = Substring(html)
        while !rest.isEmpty {
            if rest.hasPrefix("<span class=\"sx-"), let close = rest.range(of: "\">"), let end = rest.range(of: "</span>", range: close.upperBound..<rest.endIndex) {
                let kind = String(rest[rest.index(rest.startIndex, offsetBy: 16)..<close.lowerBound])
                out.append((unescape(String(rest[close.upperBound..<end.lowerBound])), kind))
                rest = rest[end.upperBound...]
            } else {
                let next = rest.dropFirst().range(of: "<span class=\"sx-")?.lowerBound ?? rest.endIndex
                out.append((unescape(String(rest[..<next])), nil))
                rest = rest[next...]
            }
        }
        return out
    }

    static func unescape(_ s: String) -> String {
        s.replacingOccurrences(of: "&lt;", with: "<").replacingOccurrences(of: "&gt;", with: ">")
            .replacingOccurrences(of: "&quot;", with: "\"").replacingOccurrences(of: "&amp;", with: "&")
    }

    /// A link in a markdown file, resolved against that file's folder: "../jobs.csv" from "applications/a.md" is "jobs.csv".
    /// Nil for web links and anchors.
    static func relative(_ href: String, from file: String) -> String? {
        if href.hasPrefix("#") || href.range(of: "^[a-zA-Z][a-zA-Z0-9+.-]*:", options: .regularExpression) != nil { return nil }
        let clean = (href.split(separator: "#", omittingEmptySubsequences: false).first.map(String.init) ?? href)
            .split(separator: "?", omittingEmptySubsequences: false).first.map(String.init) ?? href
        let decoded = clean.removingPercentEncoding ?? clean
        let folder = file.contains("/") ? String(file[..<file.lastIndex(of: "/")!]) : ""
        var parts: [String] = []
        for seg in (folder.isEmpty ? decoded : folder + "/" + decoded).split(separator: "/") {
            if seg == ".." { _ = parts.popLast() } else if seg != "." { parts.append(String(seg)) }
        }
        return parts.isEmpty ? nil : parts.joined(separator: "/")
    }
}
