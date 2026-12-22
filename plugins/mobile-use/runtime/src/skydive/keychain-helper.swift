import Foundation
import Security

private func writeJSON(_ obj: [String: Any]) {
  if let data = try? JSONSerialization.data(withJSONObject: obj, options: []),
     let str = String(data: data, encoding: .utf8) {
    FileHandle.standardOutput.write(Data((str + "\n").utf8))
  }
}

private func fail(_ message: String, code: OSStatus? = nil) -> Never {
  var payload: [String: Any] = ["ok": false, "error": message]
  if let code = code {
    payload["code"] = Int(code)
  }
  writeJSON(payload)
  exit(1)
}

private func secErrorMessage(_ status: OSStatus) -> String {
  if let cfStr = SecCopyErrorMessageString(status, nil) as String? {
    return "Keychain error (\(status)): \(cfStr)"
  }
  return "Keychain error (OSStatus \(status))"
}

let inputData = FileHandle.standardInput.readDataToEndOfFile()
guard !inputData.isEmpty,
      let rawObj = try? JSONSerialization.jsonObject(with: inputData, options: []),
      let req = rawObj as? [String: Any] else {
  fail("Invalid JSON request on stdin.")
}

guard let op = req["op"] as? String,
      let service = req["service"] as? String, !service.isEmpty,
      let account = req["account"] as? String, !account.isEmpty else {
  fail("Missing required fields: op, service, account.")
}

switch op {
case "has":
  let query: [String: Any] = [
    kSecClass as String: kSecClassGenericPassword,
    kSecAttrService as String: service,
    kSecAttrAccount as String: account,
    kSecReturnAttributes as String: false,
    kSecMatchLimit as String: kSecMatchLimitOne,
  ]
  let status = SecItemCopyMatching(query as CFDictionary, nil)
  if status == errSecSuccess {
    writeJSON(["ok": true, "found": true])
  } else if status == errSecItemNotFound {
    writeJSON(["ok": true, "found": false])
  } else {
    fail(secErrorMessage(status), code: status)
  }

case "get":
  let query: [String: Any] = [
    kSecClass as String: kSecClassGenericPassword,
    kSecAttrService as String: service,
    kSecAttrAccount as String: account,
    kSecReturnData as String: true,
    kSecMatchLimit as String: kSecMatchLimitOne,
  ]
  var result: CFTypeRef?
  let status = SecItemCopyMatching(query as CFDictionary, &result)
  if status == errSecSuccess {
    guard let data = result as? Data, let secret = String(data: data, encoding: .utf8) else {
      fail("Keychain item data is not valid UTF-8.")
    }
    writeJSON(["ok": true, "found": true, "secret": secret])
  } else if status == errSecItemNotFound {
    writeJSON(["ok": true, "found": false])
  } else {
    fail(secErrorMessage(status), code: status)
  }

case "set":
  guard let secret = req["secret"] as? String, !secret.isEmpty,
        let secretData = secret.data(using: .utf8) else {
    fail("Missing non-empty secret for set operation.")
  }
  let query: [String: Any] = [
    kSecClass as String: kSecClassGenericPassword,
    kSecAttrService as String: service,
    kSecAttrAccount as String: account,
  ]
  let updateAttrs: [String: Any] = [
    kSecValueData as String: secretData,
    kSecAttrAccessible as String: kSecAttrAccessibleWhenUnlockedThisDeviceOnly,
  ]
  var status = SecItemUpdate(query as CFDictionary, updateAttrs as CFDictionary)
  if status == errSecItemNotFound {
    var addQuery = query
    addQuery[kSecValueData as String] = secretData
    addQuery[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
    status = SecItemAdd(addQuery as CFDictionary, nil)
  }
  if status == errSecSuccess {
    writeJSON(["ok": true])
  } else {
    fail(secErrorMessage(status), code: status)
  }

case "delete":
  let query: [String: Any] = [
    kSecClass as String: kSecClassGenericPassword,
    kSecAttrService as String: service,
    kSecAttrAccount as String: account,
  ]
  let status = SecItemDelete(query as CFDictionary)
  if status == errSecSuccess {
    writeJSON(["ok": true, "deleted": true])
  } else if status == errSecItemNotFound {
    writeJSON(["ok": true, "deleted": false])
  } else {
    fail(secErrorMessage(status), code: status)
  }

default:
  fail("Unsupported keychain operation.")
}
