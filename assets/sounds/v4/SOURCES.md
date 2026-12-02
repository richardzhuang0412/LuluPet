# 第四轮声音素材（用户 human review 通过，2026-10-01 审听包 S01…S48）

个人非商用。来自 design/review/2026-10-01/sounds/（单声道 44.1 kHz，响度约 -18 dB RMS，首尾淡入淡出），这里转成 AAC m4a。文件名 = 审听包编号。`who` = 说话的角色（用于 sounds.json 的 `visitor` 过滤）。

| 文件 | 来源 | 标题 | 账号 | 时间 | 内容 | who |
|---|---|---|---|---|---|---|
| S01.m4a | https://www.bilibili.com/video/BV1GMgk6PE5a | 噜噜才能哄好emo噜妹 | 噜妹噜噜岁岁甜 | 0.20–2.20s | “噜妹～我来啦！” | 噜噜 |
| S02.m4a | https://www.bilibili.com/video/BV1Z9t86REqr | 噜噜站起来了#水豚噜噜 #表情包 #轻漫计划 #噜妹 | 噜噜饭搭子 | 0.00–1.33s | 噜妹对噜噜：“老公你回来啦～” | 噜妹 |
| S03.m4a | https://www.bilibili.com/video/BV1oiKm6yE4s | 噜妹一会儿不见噜噜就很想噜噜哦 | 噜妹噜噜岁岁甜 | 0.32–1.25s | 噜妹喊“噜噜”（只留第一声，人声轨） | 噜妹 |
| S06.m4a | https://www.bilibili.com/video/BV1oiKm6yE4s | 噜妹一会儿不见噜噜就很想噜噜哦 | 噜妹噜噜岁岁甜 | 10.90–13.60s | 噜妹“我想你了” | 噜妹 |
| S08.m4a | https://www.bilibili.com/video/BV1QrbH6REU3 | 可爱噜妹不慎落水，噜噜却袖手旁观 | 噜妹噜噜的小时光 | 1.80–3.50s | 噜噜大喊“救命！” | 噜噜 |
| S10.m4a | https://www.bilibili.com/video/BV1YVgv62EyE | 你敢放屁，就给你堵住哦 | 噜妹噜噜岁岁甜 | 0.14–1.40s | “哼！” | 不确定 |
| S38.m4a | https://www.bilibili.com/video/BV1NF411u7VR | 打呼 #08 打鼾 打呼噜 音效 (HQ) | 8号披萨PizzaNo8 | 8.42–10.34s | 打呼噜 | 音效 |
| S39.m4a | https://www.bilibili.com/video/BV1pY4y1Y7ge | 打呼 #11 打鼾 打呼噜 音效 (HQ) | 8号披萨PizzaNo8 | 4.70–6.74s | 打呼噜 | 音效 |
| lulu_comein.m4a | https://www.bilibili.com/video/BV1GMgk6PE5a | 噜噜才能哄好emo噜妹 | 噜妹噜噜岁岁甜 | 0.40–2.00s（和 lulu_comein_01.gif 对齐：片段 0.40 起，GIF 末帧定格 0.75 s 等台词说完） | 噜噜推门“噜妹～我来啦”原声，开头不淡入以保持对齐 | 噜噜 |

## 2026-12-01 审听后的删改

用户把上线的声音都听了一遍后提的意见。S02、S03 从本地原视频（design/review/2026-10-01/raw/）重新剪，没有新下载；上表的时间已经是新的。
改动是看波形、频谱和电平做的，没有人真正听过改完的结果（对比页 design/sound-review/changes-v0211.html，私有）。总表见上一层的 SOURCES.md。

- S02（原 0.00–1.70s，“最后一点有个‘嗯’删掉”）：“啦”在 1.26 s 收完，1.365 s 有一下很短的咔哒声，1.525 s 起是另一个声音的“嗯”（原来还被 1.70 s 的终点切了一半）。
  现在剪到 1.33 s，最后 50 ms 淡出；音量（相对原视频 -9.1 dB）和原来一样。时长 1.72 → 1.35 s。
- S03（原 0.30–2.00s，“背景音去掉；第一声噜噜就够了，不要第二声”）：第一声在 0.36–1.18 s，第二声 1.30 s 起。
  现在 0.32–1.25 s（15 ms 淡入、60 ms 淡出），用 demucs（htdemucs，4 次随机平移取平均，固定随机种子）拆出人声轨，响度对到 -18.0 LUFS。时长 1.72 → 0.95 s。
  人声前后没有声音的地方，背景从比人声低 9 dB 降到低 45 dB；人声最强的 32 个泛音和原混音比平均只差 0.4 dB。
- 原来这里还有一条 S05（噜噜哼歌“啦啦啦～”，同一个视频的 2.00–3.94 s），用户标了“想删掉”：文件删了，sounds.json 里它专用的那个键也删了，
  `dance` 合体动画不再绑定声音，改放类别声音 happy。
