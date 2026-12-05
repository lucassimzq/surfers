import SwiftUI

/// A form an agent asked, in the chat: a short card with progress. Answer opens the whole form as a sheet,
/// one section per step. After you send, the card shows a summary and Change answers.
@MainActor
struct FormChatCard: View {
    @Environment(AppStore.self) private var store
    let message: Message
    /// The task is done, so answers can't change any more.
    var closed = false
    @State private var open = false
    @State private var showAnswers = false

    var body: some View {
        if let form = message.form {
            switch form.status {
            case "withdrawn":
                Text("\(form.spec.title): replaced by a newer form.").font(.footnote).foregroundStyle(Theme.ink3)
            case "dismissed":
                HStack(spacing: 8) {
                    Text("\(form.spec.title) · answered in chat").font(.footnote).foregroundStyle(Theme.ink3)
                    if !closed {
                        Button("Open") { open = true }
                            .font(.footnote.weight(.medium))
                            .foregroundStyle(Theme.ink2)
                    }
                }
                .sheet(isPresented: $open) { FormSheet(messageId: message.id) }
            case "sent":
                sent(form)
            default:
                waiting(form)
            }
        }
    }

    private func waiting(_ form: FormState) -> some View {
        let qs = form.spec.questions
        let done = qs.filter { Forms.answered($0, Forms.draft(of: $0, in: form.draft ?? [:])) }.count
        return VStack(alignment: .leading, spacing: 10) {
            Text(form.spec.title).font(.callout.weight(.semibold))
            Text("\(qs.count == 1 ? "1 question" : "\(qs.count) questions") · \(done) done").font(.footnote).foregroundStyle(Theme.ink3)
            ProgressBar(value: qs.isEmpty ? 0 : Double(done) / Double(qs.count))
            Button("Answer") { open = true }
                .buttonStyle(InkButton(wide: true))
        }
        .padding(15)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.raised, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
        .sheet(isPresented: $open) { FormSheet(messageId: message.id) }
    }

    private func sent(_ form: FormState) -> some View {
        let qs = form.spec.questions
        let got = qs.filter { form.answers?[$0.id]?.status == "answered" }.count
        return VStack(alignment: .leading, spacing: 10) {
            Text(form.spec.title).font(.callout.weight(.semibold))
            Text("Sent · \(got) answered" + (qs.count > got ? ", \(qs.count - got) not" : "")).font(.footnote).foregroundStyle(Theme.ink3)
            Button {
                withAnimation(.snappy) { showAnswers.toggle() }
            } label: {
                HStack(spacing: 5) {
                    Image(systemName: "chevron.right").font(.caption2.weight(.bold)).rotationEffect(.degrees(showAnswers ? 90 : 0))
                    Text(showAnswers ? "Hide your answers" : "Show your answers")
                }
                .font(.subheadline)
                .foregroundStyle(Theme.ink2)
            }
            .buttonStyle(.plain)
            if showAnswers {
                VStack(alignment: .leading, spacing: 0) {
                    ForEach(qs) { q in
                        let a = form.answers?[q.id]
                        VStack(alignment: .leading, spacing: 2) {
                            Text(q.label).font(.footnote).foregroundStyle(Theme.ink2)
                            Text(Forms.text(q, a)).font(.subheadline).foregroundStyle(a?.status == "answered" ? Theme.ink : Theme.ink3).textSelection(.enabled)
                        }
                        .padding(.vertical, 7)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .overlay(alignment: .top) { Theme.hover.frame(height: 1) }
                    }
                }
            }
            if !closed {
                Button("Change answers") { open = true }
                    .buttonStyle(InkButton(quiet: true, wide: true))
            }
        }
        .padding(15)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.raised, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
        .sheet(isPresented: $open) { FormSheet(messageId: message.id) }
    }
}

struct ProgressBar: View {
    let value: Double

    var body: some View {
        GeometryReader { g in
            ZStack(alignment: .leading) {
                Capsule().fill(Theme.hover)
                Capsule().fill(Theme.ink).frame(width: max(0, min(1, value)) * g.size.width)
            }
        }
        .frame(height: 4)
        .animation(.snappy, value: value)
    }
}

/// The whole form, full screen. Close keeps your draft (on the Mac, so the Mac shows it too).
@MainActor
struct FormSheet: View {
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    let messageId: String
    @State private var draft: [String: FormDraftAnswer] = [:]
    @State private var step = 0
    @State private var loaded = false
    @State private var lastEdit = Date.distantPast
    @State private var saving: Task<Void, Never>?
    @State private var sending = false
    @State private var sent = 0

    var body: some View {
        NavigationStack {
            Group {
                if let form = store.form(messageId)?.form {
                    content(form)
                } else {
                    Gone(what: "This form was removed")
                }
            }
            // Over the sheet: the one on Home is underneath it, where a failed Send said nothing you could see.
            .notices()
        }
    }

    private func content(_ form: FormState) -> some View {
        let spec = form.spec
        let sections = spec.sections
        let current = sections.indices.contains(step) ? sections[step] : sections.first
        let numbers = Dictionary(uniqueKeysWithValues: spec.questions.enumerated().map { ($1.id, $0 + 1) })
        return ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                VStack(alignment: .leading, spacing: 3) {
                    Text(spec.title).font(.title3.weight(.semibold))
                    Text(spec.intro ?? "Skip anything you'd rather not answer.").font(.subheadline).foregroundStyle(Theme.ink2)
                }
                if sections.count > 1 { steps(sections) }
                if let current {
                    VStack(alignment: .leading, spacing: 0) {
                        ForEach(current.questions) { q in
                            FormField(q: q, n: numbers[q.id] ?? 0, a: Forms.draft(of: q, in: draft)) { set(q, $0) }
                                .padding(.vertical, 14)
                                .overlay(alignment: .top) { if q.id != current.questions.first?.id { Theme.line.frame(height: 1) } }
                        }
                    }
                    .id(step)
                    .transition(.opacity)
                }
            }
            .padding(.horizontal, 18)
            .padding(.vertical, 12)
        }
        .scrollDismissesKeyboard(.interactively)
        .screenBackground()
        .safeAreaInset(edge: .bottom, spacing: 0) { footer(form) }
        .navigationTitle(spec.questions.count == 1 ? "1 question" : "\(spec.questions.count) questions")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .cancellationAction) { Button("Close") { dismiss() } }
        }
        .sensoryFeedback(.success, trigger: sent)
        .onAppear {
            guard !loaded else { return }
            loaded = true
            // What you filled in here and the Mac hasn't got yet wins over the Mac's copy.
            let kept = FormDrafts.get(messageId)
            draft = kept?.draft ?? form.draft ?? [:]
            step = min(max(kept?.step ?? form.step ?? 0, 0), max(sections.count - 1, 0))
        }
        // The same form answered on the Mac: take its draft, unless you are typing here right now.
        .onChange(of: form.draft) { _, new in
            if Date().timeIntervalSince(lastEdit) > 2, let new, new != draft { draft = new }
        }
        .onDisappear { flush() }
    }

    private func steps(_ sections: [FormSection]) -> some View {
        // Wraps onto a second line when there are many sections, as on the Mac: nothing scrolls sideways.
        Flow(spacing: 4) {
            ForEach(Array(sections.enumerated()), id: \.offset) { i, s in
                let got = s.questions.filter { Forms.answered($0, Forms.draft(of: $0, in: draft)) }.count
                Button {
                    go(i)
                } label: {
                    HStack(spacing: 5) {
                        Text(s.title)
                        Text("\(got)/\(s.questions.count)").monospacedDigit().foregroundStyle(Theme.ink3)
                    }
                    .font(.footnote.weight(i == step ? .semibold : .medium))
                    .foregroundStyle(i == step ? Theme.ink : Theme.ink2)
                    .padding(.horizontal, 10)
                    .padding(.vertical, 6)
                    .background(i == step ? Theme.hover : Color.clear, in: RoundedRectangle(cornerRadius: 9, style: .continuous))
                }
                .buttonStyle(.plain)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func footer(_ form: FormState) -> some View {
        let qs = form.spec.questions
        let done = qs.filter { Forms.answered($0, Forms.draft(of: $0, in: draft)) }.count
        let guesses = qs.filter { Forms.draft(of: $0, in: draft).guess == true && Forms.answered($0, Forms.draft(of: $0, in: draft)) }.count
        let last = step >= form.spec.sections.count - 1
        return VStack(spacing: 10) {
            VStack(alignment: .leading, spacing: 6) {
                Text(LocalizedStringKey("**\(done) of \(qs.count)** done" + (guesses > 0 ? " · \(guesses) \(guesses == 1 ? "is a guess" : "are guesses")" : "")))
                    .font(.footnote)
                    .foregroundStyle(Theme.ink2)
                ProgressBar(value: qs.isEmpty ? 0 : Double(done) / Double(qs.count))
            }
            HStack(spacing: 8) {
                if step > 0 {
                    Button("Back") { go(step - 1) }.buttonStyle(InkButton(quiet: true, wide: true))
                }
                if !last {
                    Button("Next") { go(step + 1) }.buttonStyle(InkButton(wide: true))
                } else {
                    Button {
                        send()
                    } label: {
                        if sending { ProgressView().tint(Theme.onInk) } else { Text(form.status == "sent" ? "Send changes" : "Send answers") }
                    }
                    .buttonStyle(InkButton(wide: true))
                    .disabled(sending)
                }
            }
            if last && done < qs.count {
                Text("\(qs.count - done) empty \(qs.count - done == 1 ? "question goes" : "questions go") back as not answered.")
                    .font(.caption)
                    .foregroundStyle(Theme.ink3)
            }
        }
        .padding(.horizontal, 16)
        .padding(.top, 12)
        .padding(.bottom, 8)
        .background(Theme.bg)
        .overlay(alignment: .top) { Theme.line.frame(height: 1) }
    }

    // MARK: Changes

    private func set(_ q: FormQuestion, _ a: FormDraftAnswer) {
        lastEdit = Date()
        draft[q.id] = a
        save()
    }

    private func go(_ i: Int) {
        withAnimation(.snappy) { step = i }
        save()
    }

    /// Half a second after you stop typing, the draft goes to the Mac.
    private func save() {
        saving?.cancel()
        let d = draft
        let s = step
        saving = Task { @MainActor in
            try? await Task.sleep(for: .milliseconds(500))
            guard !Task.isCancelled else { return }
            await store.saveForm(messageId, draft: d, step: s)
            saving = nil
        }
    }

    private func flush() {
        guard saving != nil else { return }
        saving?.cancel()
        saving = nil
        let d = draft
        let s = step
        Task { @MainActor in await store.saveForm(messageId, draft: d, step: s) }
    }

    private func send() {
        saving?.cancel()
        saving = nil
        sending = true
        Task { @MainActor in
            if await store.sendForm(messageId, draft: draft) {
                sent += 1
                dismiss()
            }
            sending = false
        }
    }
}

// MARK: - Fields

/// One question: its label, Skip (and Prefer not to say where offered), and its input.
@MainActor
struct FormField: View {
    let q: FormQuestion
    let n: Int
    let a: FormDraftAnswer
    let set: (FormDraftAnswer) -> Void

    private var out: Bool { a.status == "skipped" || a.status == "prefer_not" }

    private func mark(_ status: String) {
        var b = a
        b.status = status
        set(b)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 9) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text("\(n)").font(.footnote).monospacedDigit().foregroundStyle(Theme.ink3).frame(width: 18, alignment: .leading)
                Text(q.label).font(.callout.weight(out ? .medium : .semibold)).foregroundStyle(out ? Theme.ink2 : Theme.ink)
                if q.optional == true { Text("Optional").font(.caption).foregroundStyle(Theme.ink3) }
                Spacer(minLength: 4)
                if out {
                    Text(a.status == "skipped" ? "Skipped" : "Prefer not to say").font(.caption).foregroundStyle(Theme.ink3)
                    Button("Undo") { set(FormDraftAnswer(value: a.value, detail: a.detail, guess: a.guess)) }.font(.footnote)
                } else {
                    if q.preferNot == true {
                        Button("Prefer not to say") { mark("prefer_not") }.font(.footnote).foregroundStyle(Theme.ink3)
                    }
                    Button("Skip") { mark("skipped") }.font(.footnote).foregroundStyle(Theme.ink3)
                }
            }
            if !out {
                VStack(alignment: .leading, spacing: 9) {
                    if let help = q.help, !help.isEmpty { Text(help).font(.subheadline).foregroundStyle(Theme.ink2) }
                    input
                    if let s = q.suggestions, !s.isEmpty, !Forms.answered(q, a) {
                        Flow(spacing: 6) {
                            Text("Fill with").font(.footnote).foregroundStyle(Theme.ink3)
                            ForEach(Array(s.enumerated()), id: \.offset) { _, x in
                                Button(x.label) { put(x.value) }
                                    .font(.footnote)
                                    .padding(.horizontal, 10).padding(.vertical, 4)
                                    .background(Theme.hover, in: Capsule())
                                    .buttonStyle(.plain)
                            }
                        }
                    }
                    if a.guess == true {
                        HStack(spacing: 8) {
                            Text("Guess").font(.caption.weight(.semibold)).foregroundStyle(Theme.ink2)
                                .padding(.horizontal, 8).padding(.vertical, 1)
                                .overlay { Capsule().strokeBorder(Theme.ink3, style: StrokeStyle(lineWidth: 1, dash: [3, 2])) }
                            Text(q.guessSource ?? "").font(.footnote).foregroundStyle(Theme.ink3)
                        }
                    }
                }
                .padding(.leading, 26)
            }
        }
    }

    /// Any change makes it yours: the dashed "guess" look goes. Keeps the follow-up text.
    private func put(_ v: JSONValue?) {
        set(FormDraftAnswer(value: v, detail: a.detail))
    }

    /// The same, with new follow-up text (or none).
    private func put(_ v: JSONValue?, detail: String?) {
        set(FormDraftAnswer(value: v, detail: detail))
    }

    private func text(_ key: String? = nil) -> Binding<String> {
        Binding(
            get: { key.map { a.value?[$0] ?? "" } ?? (a.value?.string ?? "") },
            set: { new in
                if let key {
                    var o = a.value?.object ?? [:]
                    o[key] = .string(new)
                    put(.object(o))
                } else {
                    put(.string(new))
                }
            }
        )
    }

    @ViewBuilder private var input: some View {
        let guess = a.guess == true
        switch q.type {
        case "long":
            TextField("Your answer", text: text(), axis: .vertical).lineLimit(3...10).fieldBox(guess)
        case "phone":
            TextField("+60 12-345 6789", text: text()).keyboardType(.phonePad).textContentType(.telephoneNumber).fieldBox(guess)
        case "number":
            TextField("Number", text: text()).keyboardType(.decimalPad).fieldBox(guess)
        case "date":
            DateField(value: a.value?.string ?? "", guess: guess) { put(.string($0)) }
        case "choice":
            choice(guess)
        case "multi":
            multi(guess)
        case "yesno":
            let v: Bool? = { if case .bool(let b) = a.value { return b }; return nil }()
            Flow(spacing: 6) {
                ForEach([true, false], id: \.self) { b in
                    Chip(label: b ? "Yes" : "No", on: v == b, guess: guess) { put(v == b ? nil : .bool(b), detail: b ? a.detail : nil) }
                }
            }
            if let f = q.followup, v == true {
                TextField(f, text: Binding(get: { a.detail ?? "" }, set: { put(.bool(true), detail: $0) })).fieldBox(false)
            }
        case "money":
            money(guess)
        case "duration":
            let unit = a.value?["unit"].isEmpty == false ? a.value!["unit"] : "weeks"
            HStack(spacing: 8) {
                TextField("Number", text: Binding(get: { a.value?["amount"] ?? "" }, set: { put(.object(["amount": .string($0), "unit": .string(unit)])) }))
                    .keyboardType(.decimalPad).fieldBox(guess).frame(maxWidth: 110)
                Picker("Unit", selection: Binding(get: { unit }, set: { put(.object(["amount": .string(a.value?["amount"] ?? ""), "unit": .string($0)])) })) {
                    ForEach(["days", "weeks", "months"], id: \.self) { Text($0).tag($0) }
                }
                .pickerStyle(.segmented)
            }
        case "address":
            VStack(spacing: 8) {
                TextField("Street", text: text("street")).textContentType(.fullStreetAddress).fieldBox(guess && !(a.value?["street"] ?? "").isEmpty)
                HStack(spacing: 8) {
                    TextField("City", text: text("city")).textContentType(.addressCity).fieldBox(guess && !(a.value?["city"] ?? "").isEmpty)
                    TextField("State", text: text("state")).textContentType(.addressState).fieldBox(guess && !(a.value?["state"] ?? "").isEmpty)
                }
                TextField("Postcode", text: text("postcode")).textContentType(.postalCode).keyboardType(.numbersAndPunctuation).fieldBox(guess && !(a.value?["postcode"] ?? "").isEmpty)
            }
        default:
            TextField("Your answer", text: text()).fieldBox(guess)
        }
    }

    @ViewBuilder private func choice(_ guess: Bool) -> some View {
        let opts = q.options ?? []
        let v = a.value?.string ?? ""
        let isOther = q.other == true && (a.detail == "other" || (!v.isEmpty && !opts.contains(v)))
        Flow(spacing: 6) {
            ForEach(opts, id: \.self) { o in
                let on = v == o && !isOther
                Chip(label: o, note: q.recommended == o ? "Recommended" : nil, on: on, guess: on && guess) { put(on ? nil : .string(o), detail: nil) }
            }
            if q.other == true {
                Chip(label: "Other", on: isOther, guess: false) {
                    if isOther { put(nil, detail: nil) } else { put(.string(""), detail: "other") }
                }
            }
        }
        if isOther {
            TextField("Type it", text: Binding(get: { v }, set: { put(.string($0), detail: "other") })).fieldBox(guess)
        }
    }

    @ViewBuilder private func multi(_ guess: Bool) -> some View {
        let list = a.value?.strings ?? []
        let otherOn = a.detail != nil
        Flow(spacing: 6) {
            ForEach(q.options ?? [], id: \.self) { o in
                let on = list.contains(o)
                Chip(label: o, on: on, guess: on && guess) {
                    put(.array((on ? list.filter { $0 != o } : list + [o]).map { .string($0) }))
                }
            }
            if q.other == true {
                Chip(label: "Other", on: otherOn, guess: false) {
                    put(.array(list.map { .string($0) }), detail: otherOn ? nil : "")
                }
            }
        }
        if otherOn {
            TextField("Type it", text: Binding(get: { a.detail ?? "" }, set: { put(.array(list.map { .string($0) }), detail: $0) })).fieldBox(false)
        }
    }

    @ViewBuilder private func money(_ guess: Bool) -> some View {
        let cur = q.currency ?? ""
        let per = a.value?["per"].isEmpty == false ? a.value!["per"] : (q.per == "month" ? "month" : "year")
        let upd: (String, String) -> Void = { k, x in
            var o: [String: JSONValue] = ["min": .string(a.value?["min"] ?? ""), "max": .string(a.value?["max"] ?? ""), "per": .string(per)]
            o[k] = .string(x)
            put(.object(o))
        }
        HStack(spacing: 8) {
            HStack(spacing: 6) {
                Text(cur).font(.footnote).foregroundStyle(Theme.ink3)
                TextField("Amount", text: Binding(get: { a.value?["min"] ?? "" }, set: { upd("min", $0) })).keyboardType(.decimalPad)
            }
            .fieldBox(guess)
            Text("to").font(.footnote).foregroundStyle(Theme.ink3)
            HStack(spacing: 6) {
                Text(cur).font(.footnote).foregroundStyle(Theme.ink3)
                TextField("Up to", text: Binding(get: { a.value?["max"] ?? "" }, set: { upd("max", $0) })).keyboardType(.decimalPad)
            }
            .fieldBox(false)
        }
        if q.per == "either" {
            Picker("Per", selection: Binding(get: { per }, set: { upd("per", $0) })) {
                Text("per month").tag("month")
                Text("per year").tag("year")
            }
            .pickerStyle(.segmented)
        } else {
            Text("per \(per)").font(.footnote).foregroundStyle(Theme.ink3)
        }
    }
}

/// A date, or a button to pick one. Kept as YYYY-MM-DD, the same as the Mac.
private struct DateField: View {
    let value: String
    let guess: Bool
    let set: (String) -> Void
    private static let format: DateFormatter = {
        let f = DateFormatter()
        f.calendar = Calendar(identifier: .gregorian)
        f.locale = Locale(identifier: "en_US_POSIX")
        f.dateFormat = "yyyy-MM-dd"
        return f
    }()

    var body: some View {
        if let d = Self.format.date(from: value) {
            HStack {
                DatePicker("Date", selection: Binding(get: { d }, set: { set(Self.format.string(from: $0)) }), displayedComponents: .date)
                    .labelsHidden()
                Button("Clear") { set("") }.font(.footnote)
            }
        } else {
            Button("Pick a date") { set(Self.format.string(from: Date())) }
                .buttonStyle(InkButton(quiet: true))
        }
    }
}

/// A pill to pick. Filled when picked; dashed while it is the agent's guess.
private struct Chip: View {
    /// Round like a pill on one line, still neat when a long choice takes several.
    static let shape = RoundedRectangle(cornerRadius: 18, style: .continuous)
    let label: String
    var note: String?
    let on: Bool
    let guess: Bool
    let tap: () -> Void

    var body: some View {
        Button(action: tap) {
            HStack(spacing: 5) {
                if on { Image(systemName: "checkmark").font(.caption.weight(.bold)) }
                // A long choice wraps onto more lines inside the chip, as on the Mac.
                Text(label).multilineTextAlignment(.leading).fixedSize(horizontal: false, vertical: true)
                if let note { Text(note).font(.caption).opacity(0.75) }
            }
            .font(.subheadline)
            .padding(.horizontal, 13)
            .padding(.vertical, 8)
            .foregroundStyle(on && !guess ? Theme.onInk : Theme.ink)
            .background(on && !guess ? Theme.ink : Theme.raised, in: Self.shape)
            .overlay {
                if guess { Self.shape.strokeBorder(Theme.ink3, style: StrokeStyle(lineWidth: 1, dash: [4, 3])) }
                else if !on { Self.shape.strokeBorder(Theme.hover) }
            }
            .contentShape(Self.shape)
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(on ? .isSelected : [])
        .sensoryFeedback(.selection, trigger: on)
    }
}

private struct FieldBox: ViewModifier {
    let guess: Bool

    func body(content: Content) -> some View {
        content
            .padding(.horizontal, 12)
            .padding(.vertical, 10)
            .background(Theme.raised, in: RoundedRectangle(cornerRadius: Theme.Radius.button, style: .continuous))
            .overlay {
                RoundedRectangle(cornerRadius: Theme.Radius.button, style: .continuous)
                    .strokeBorder(guess ? Theme.ink3 : Theme.hover, style: StrokeStyle(lineWidth: 1, dash: guess ? [4, 3] : []))
            }
    }
}

private extension View {
    func fieldBox(_ guess: Bool) -> some View { modifier(FieldBox(guess: guess)) }
}

/// Lays children out in rows, wrapping when a row is full. For choice pills.
struct Flow: Layout {
    var spacing: CGFloat = 6

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let rows = arrange(proposal.width ?? .infinity, subviews)
        let width = rows.map(\.width).max() ?? 0
        let height = rows.map(\.height).reduce(0, +) + spacing * CGFloat(max(rows.count - 1, 0))
        return CGSize(width: proposal.width ?? width, height: height)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        var y = bounds.minY
        for row in arrange(bounds.width, subviews) {
            var x = bounds.minX
            for i in row.items {
                let fitted = Self.size(of: subviews[i], in: bounds.width)
                subviews[i].place(at: CGPoint(x: x, y: y + (row.height - fitted.height) / 2), proposal: ProposedViewSize(fitted))
                x += fitted.width + spacing
            }
            y += row.height + spacing
        }
    }

    /// Its natural size, or, when that's wider than the row, its size wrapped to the row's width.
    private static func size(of view: LayoutSubview, in maxWidth: CGFloat) -> CGSize {
        let natural = view.sizeThatFits(.unspecified)
        guard natural.width > maxWidth, maxWidth.isFinite else { return natural }
        let wrapped = view.sizeThatFits(ProposedViewSize(width: maxWidth, height: nil))
        return CGSize(width: min(wrapped.width, maxWidth), height: wrapped.height)
    }

    private struct Row {
        var items: [Int] = []
        var width: CGFloat = 0
        var height: CGFloat = 0
    }

    private func arrange(_ maxWidth: CGFloat, _ subviews: Subviews) -> [Row] {
        var rows: [Row] = []
        var row = Row()
        for i in subviews.indices {
            let size = Self.size(of: subviews[i], in: maxWidth)
            let w = size.width
            if !row.items.isEmpty && row.width + spacing + w > maxWidth {
                rows.append(row)
                row = Row()
            }
            row.width += (row.items.isEmpty ? 0 : spacing) + w
            row.height = max(row.height, size.height)
            row.items.append(i)
        }
        if !row.items.isEmpty { rows.append(row) }
        return rows
    }
}
