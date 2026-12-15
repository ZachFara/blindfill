// Touch ID (or Mac password) prompt for one blindfill request.
// Usage: swift approve.swift "<reason>"   exit 0 = approved, 1 = denied, 2 = no-biometrics (prints "no-biometrics").
import Foundation
import LocalAuthentication

let reason = CommandLine.arguments.count > 1 ? CommandLine.arguments[1] : "Allow an agent sign-in?"
let context = LAContext()
var error: NSError?
guard context.canEvaluatePolicy(.deviceOwnerAuthentication, error: &error) else {
    print("no-biometrics")
    exit(2)
}
let done = DispatchSemaphore(value: 0)
var approved = false
context.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: reason) { ok, _ in
    approved = ok
    done.signal()
}
done.wait()
exit(approved ? 0 : 1)
