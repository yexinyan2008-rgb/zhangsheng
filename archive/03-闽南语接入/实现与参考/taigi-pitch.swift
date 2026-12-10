import AVFoundation
import Foundation

for path in CommandLine.arguments.dropFirst() {
    let inputURL = URL(fileURLWithPath: path)
    let input = try AVAudioFile(forReading: inputURL)
    let engine = AVAudioEngine()
    let player = AVAudioPlayerNode()
    let pitch = AVAudioUnitTimePitch()
    pitch.pitch = ProcessInfo.processInfo.environment["WECHAT_TAIGI_PITCH"].flatMap(Float.init) ?? 430
    engine.attach(player)
    engine.attach(pitch)
    let format = input.processingFormat
    engine.connect(player, to: pitch, format: format)
    engine.connect(pitch, to: engine.mainMixerNode, format: format)
    try engine.enableManualRenderingMode(.offline, format: format, maximumFrameCount: 4096)
    try engine.start()
    player.scheduleFile(input, at: nil)
    player.play()
    let outputURL = inputURL.deletingPathExtension().appendingPathExtension("female.wav")
    let output = try AVAudioFile(forWriting: outputURL, settings: input.fileFormat.settings)
    let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: 4096)!
    let end = input.length + AVAudioFramePosition(format.sampleRate / 2)
    while engine.manualRenderingSampleTime < end {
        let count = AVAudioFrameCount(min(4096, end - engine.manualRenderingSampleTime))
        guard try engine.renderOffline(count, to: buffer) == .success else {
            throw NSError(domain: "AudioRender", code: 1)
        }
        try output.write(from: buffer)
    }
    player.stop()
    engine.stop()
}
