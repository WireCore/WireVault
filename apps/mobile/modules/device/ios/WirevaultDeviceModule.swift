import AVFoundation
import CoreImage
import ExpoModulesCore
import UIKit
import UniformTypeIdentifiers

// Written for iOS, never built or run here (no Mac): AVFoundation and
// Core Image decode QR codes on the device, no network.
public class WirevaultDeviceModule: Module {
  public func definition() -> ModuleDefinition {
    Name("WirevaultDevice")

    // Changes with every restart of the phone: `time:<boot time in ms>`.
    Function("bootId") { () -> String? in
      var boot = timeval()
      var size = MemoryLayout<timeval>.stride
      var mib: [Int32] = [CTL_KERN, KERN_BOOTTIME]
      guard sysctl(&mib, 2, &boot, &size, nil, 0) == 0 else { return nil }
      return "time:\(Int64(boot.tv_sec) * 1000 + Int64(boot.tv_usec) / 1000)"
    }

    AsyncFunction("decodeQrImage") { (uri: String) -> String? in
      guard let url = URL(string: uri), let image = CIImage(contentsOf: url) else { return nil }
      let detector = CIDetector(
        ofType: CIDetectorTypeQRCode, context: nil,
        options: [CIDetectorAccuracy: CIDetectorAccuracyHigh])
      let found = detector?.features(in: image).compactMap { ($0 as? CIQRCodeFeature)?.messageString }
      return found?.first
    }

    // Copied secrets stay on this device (no Handoff) and expire.
    Function("copySensitive") { (text: String, seconds: Double, _: String, _: String) in
      UIPasteboard.general.setItems(
        [[UTType.plainText.identifier: text]],
        options: [.localOnly: true, .expirationDate: Date().addingTimeInterval(seconds)])
    }

    View(QrScannerView.self) {
      Events("onCode")
      Prop("torch") { (view: QrScannerView, on: Bool) in view.setTorch(on) }
    }
  }
}

class QrScannerView: ExpoView, AVCaptureMetadataOutputObjectsDelegate {
  let onCode = EventDispatcher()
  private let session = AVCaptureSession()
  private var previewLayer: AVCaptureVideoPreviewLayer?
  private var device: AVCaptureDevice?

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    guard let camera = AVCaptureDevice.default(for: .video),
      let input = try? AVCaptureDeviceInput(device: camera), session.canAddInput(input)
    else { return }
    device = camera
    session.addInput(input)
    let output = AVCaptureMetadataOutput()
    if session.canAddOutput(output) {
      session.addOutput(output)
      output.setMetadataObjectsDelegate(self, queue: .main)
      output.metadataObjectTypes = [.qr]
    }
    let layer = AVCaptureVideoPreviewLayer(session: session)
    layer.videoGravity = .resizeAspectFill
    self.layer.addSublayer(layer)
    previewLayer = layer
    DispatchQueue.global(qos: .userInitiated).async { self.session.startRunning() }
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    previewLayer?.frame = bounds
  }

  override func removeFromSuperview() {
    session.stopRunning()
    super.removeFromSuperview()
  }

  func setTorch(_ on: Bool) {
    guard let device, device.hasTorch, (try? device.lockForConfiguration()) != nil else { return }
    device.torchMode = on ? .on : .off
    device.unlockForConfiguration()
  }

  func metadataOutput(
    _ output: AVCaptureMetadataOutput, didOutput objects: [AVMetadataObject],
    from connection: AVCaptureConnection
  ) {
    for object in objects {
      if let text = (object as? AVMetadataMachineReadableCodeObject)?.stringValue {
        onCode(["data": text])
      }
    }
  }
}
