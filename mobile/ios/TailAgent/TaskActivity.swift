import ActivityKit
import Foundation

struct TaskActivity: ActivityAttributes {
    struct TaskLine: Codable, Hashable {
        var title: String
        var kind: String

        var label: String {
            switch kind {
            case "approval": return "待批准"
            case "answer": return "待回答"
            case "failed": return "失败"
            case "completed": return "已完成"
            default: return "进行中"
            }
        }
    }

    struct ContentState: Codable, Hashable {
        var running: Int
        var approval: Int
        var answer: Int
        var result: String
        // 仅由 APNs 的 content-state 提供，用于区分系统推送和前台轮询。
        var pushedAt: Int? = nil
        var tasks: [TaskLine]? = nil
        var total: Int { running + approval + answer }
        var heading: String {
            if approval > 0 { return "等待你批准" }
            if answer > 0 { return "等待你回答" }
            if running > 0 { return "Codex 正在处理" }
            return result == "failed" ? "任务失败" : result == "completed" ? "任务已完成" : "任务已结束"
        }
        var summary: String {
            let counts = [(running, "进行中"), (approval, "待批准"), (answer, "待回答")]
            return counts.compactMap { $0.0 > 0 ? "\($0.0) \($0.1)" : nil }.joined(separator: " · ")
        }
        var symbol: String {
            if approval > 0 { return "hand.raised.fill" }
            if answer > 0 { return "questionmark.bubble.fill" }
            if running > 0 { return "terminal.fill" }
            return result == "failed" ? "exclamationmark.circle.fill" : "checkmark.circle.fill"
        }
    }
    let installation: String
}
