import AppKit
import QuickLookThumbnailing

let args = CommandLine.arguments
guard args.count >= 3 else {
      fputs("usage: prismthumb <input.prism> <output.png>\n", stderr)
      exit(2)
}

let input = URL(fileURLWithPath: args[1])
let output = URL(fileURLWithPath: args[2])

let semaphore = DispatchSemaphore(value: 0)
var image: CGImage?
var failure: Error?

let request = QLThumbnailGenerator.Request(
      fileAt: input,
      size: CGSize(width: 1200, height: 800),
      scale: 2,
      representationTypes: [.thumbnail, .lowQualityThumbnail]
)

QLThumbnailGenerator.shared.generateBestRepresentation(for: request) { representation, error in
                                                                          image = representation?.cgImage
                                                                          failure = error
                                                                          semaphore.signal()
                                                                     }

if semaphore.wait(timeout: .now() + 20) == .timedOut {
      fputs("timeout waiting for QuickLook thumbnail\n", stderr)
      exit(3)
}

if let failure = failure {
      fputs("quicklook error: \(failure.localizedDescription)\n", stderr)
      exit(4)
}

guard let cgImage = image else {
      fputs("no thumbnail image\n", stderr)
      exit(5)
}

let bitmap = NSBitmapImageRep(cgImage: cgImage)
guard let data = bitmap.representation(using: .png, properties: [:]) else {
      fputs("png encode failed\n", stderr)
      exit(6)
}

do {
      try data.write(to: output)
      print("ok \(cgImage.width)x\(cgImage.height) \(data.count)")
} catch {
      fputs("write failed: \(error.localizedDescription)\n", stderr)
      exit(7)
}
