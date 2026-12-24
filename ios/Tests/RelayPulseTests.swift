import Network
import XCTest
@testable import Surfers

/// A phone that changed networks can hold a connection that looks open while nothing comes through. One that stopped
/// answering pings is cut, and the link connects again as after any other drop.
@MainActor
final class RelayPulseTests: XCTestCase {
    /// The phone's end: what it heard, and whether the connection was cut.
    private final class Phone {
        var heard: Date?
        var busy = false
        var cut = false
    }

    func testAConnectionThatStopsAnsweringIsCut() async throws {
        let relay = try LocalRelay()
        defer { relay.stop() }
        let ws = URLSession.shared.webSocketTask(with: try await relay.start())
        let phone = Phone()
        ws.resume()
        Task {
            do {
                while true {
                    _ = try await ws.receive()
                    phone.heard = Date()
                }
            } catch { phone.cut = true }
        }
        let pulse = RelayLink.pulse(ws, every: 0.5, heard: { phone.heard }, busy: { phone.busy })
        defer { pulse.cancel() }

        let answered = await Wait.until { relay.pings >= 3 }
        XCTAssertTrue(answered)
        XCTAssertFalse(phone.cut, "every ping was answered")

        phone.busy = true
        relay.goQuiet()
        let quiet = relay.pings
        let waited = await Wait.until { relay.pings >= quiet + 3 }
        XCTAssertTrue(waited)
        XCTAssertFalse(phone.cut, "a file is on its way, and the answers wait behind it")

        phone.busy = false
        let cut = await Wait.until { phone.cut }
        XCTAssertTrue(cut, "nobody answers and nothing is on its way")
    }
}

/// A relay on this device. It answers every ping until told not to.
private final class LocalRelay: @unchecked Sendable {
    private let queue = DispatchQueue(label: "local-relay")
    private let listener: NWListener
    private var connections: [NWConnection] = []
    private var count = 0
    private var quiet = false

    init() throws {
        let how = NWParameters.tcp
        how.defaultProtocolStack.applicationProtocols.insert(NWProtocolWebSocket.Options(), at: 0)
        // Only this device: a port open to the network makes the Mac's firewall ask.
        how.requiredLocalEndpoint = .hostPort(host: .ipv4(.loopback), port: .any)
        listener = try NWListener(using: how)
    }

    var pings: Int { queue.sync { count } }

    func goQuiet() { queue.sync { quiet = true } }

    func stop() {
        queue.sync {
            listener.cancel()
            connections.forEach { $0.cancel() }
        }
    }

    func start() async throws -> URL {
        listener.newConnectionHandler = { [self] c in
            connections.append(c)
            c.start(queue: queue)
            read(c)
        }
        try await withCheckedThrowingContinuation { (ready: CheckedContinuation<Void, Error>) in
            listener.stateUpdateHandler = { [listener] state in
                switch state {
                case .ready: ready.resume()
                case .failed(let e): ready.resume(throwing: e)
                default: return
                }
                listener.stateUpdateHandler = nil
            }
            listener.start(queue: queue)
        }
        let port = try XCTUnwrap(listener.port)
        return try XCTUnwrap(URL(string: "ws://127.0.0.1:\(port.rawValue)"))
    }

    private func read(_ c: NWConnection) {
        c.receiveMessage { [self] data, _, _, error in
            guard error == nil, data != nil else { return }
            count += 1
            if !quiet {
                let text = NWConnection.ContentContext(identifier: "pong", metadata: [NWProtocolWebSocket.Metadata(opcode: .text)])
                c.send(content: Data(#"{"t":"pong"}"#.utf8), contentContext: text, completion: .idempotent)
            }
            read(c)
        }
    }
}
