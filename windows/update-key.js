// 更新安装包的 Ed25519 公钥（32 字节原始公钥，base64）：和 Mac 版 Sources/LuluCore/UpdateKey.swift 是同一把钥匙。
// 发版时 scripts/release.sh 用私钥（只在发版的电脑上，不在仓库里）给 Windows 安装包 / Linux AppImage 签名，传成 *.sig；
// 一键更新只运行签名对得上这把公钥的安装包（update-check.js verifySignature）。
// scripts/update_signing_key.sh init 会同时改写这里和 UpdateKey.swift；web/tests/windows-update.test.mjs 检查两边一样。
"use strict";
module.exports = { publicKeyBase64: "5A9QE/nefbjL2laE7TMwz4iPXsTVSBs05vD8lA+rWD0=" };
