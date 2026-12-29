import ActivityKit
import SwiftUI
import WidgetKit

private struct TaskRows: View {
    let context: ActivityViewContext<TaskActivity>

    private func color(_ task: TaskActivity.TaskLine) -> Color {
        switch task.kind {
        case "approval", "answer": return .orange
        case "failed": return .red
        default: return .mint
        }
    }

    var body: some View {
        let tasks = Array((context.state.tasks ?? []).prefix(3))
        if context.isStale || tasks.isEmpty {
            Text(context.isStale ? "状态待刷新，点按重新连接" : context.state.heading)
                .frame(maxWidth: .infinity, alignment: .leading).font(.subheadline)
        } else {
            VStack(alignment: .leading, spacing: 7) {
                ForEach(tasks.indices, id: \.self) { index in
                    let task = tasks[index]
                    HStack(spacing: 9) {
                        Circle().fill(color(task)).frame(width: 6, height: 6)
                        Text(task.title)
                            .font(.subheadline.weight(index == 0 ? .semibold : .regular))
                            .lineLimit(tasks.count == 1 ? 2 : 1)
                            .frame(maxWidth: .infinity, alignment: .leading)
                        Text(task.label).font(.caption.weight(.medium)).foregroundStyle(color(task))
                            .lineLimit(1).fixedSize()
                    }
                }
            }.privacySensitive()
        }
    }
}

@main
struct TailAgentLive: Widget {
    typealias Context = ActivityViewContext<TaskActivity>

    private func icon(_ c: Context) -> some View {
        Image(systemName: c.isStale ? "wifi.exclamationmark" : c.state.symbol)
            .foregroundStyle(c.isStale || c.state.approval + c.state.answer > 0 ? Color.orange : .mint)
    }

    private func count(_ c: Context) -> String {
        if c.isStale { return "待刷新" }
        if c.state.total == 0 { return "已结束" }
        return "\(c.state.total) 个任务"
    }

    private func compactTitle(_ c: Context) -> String {
        if c.isStale { return "…" }
        guard let title = c.state.tasks?.first?.title else { return "\(c.state.total)" }
        if title.hasPrefix("任务 #") { return String(title.dropFirst(3)) }
        return title
    }

    var body: some WidgetConfiguration {
        ActivityConfiguration(for: TaskActivity.self) { context in
            VStack(alignment: .leading, spacing: 10) {
                HStack(spacing: 6) {
                    icon(context)
                    Text("TailAgent").bold()
                    Spacer()
                    Text(count(context)).monospacedDigit()
                    Image(systemName: "chevron.right").font(.caption2)
                }.font(.caption).foregroundStyle(.secondary)
                TaskRows(context: context)
            }
            .padding(.horizontal, 16).padding(.vertical, 14)
            .foregroundStyle(.white)
            .activityBackgroundTint(Color(red: 0.07, green: 0.09, blue: 0.14))
            .activitySystemActionForegroundColor(.white)
            .widgetURL(URL(string: "tailagent://inbox"))
        } dynamicIsland: { context in
            DynamicIsland {
                DynamicIslandExpandedRegion(.leading) {
                    Label { Text("TailAgent").font(.subheadline.bold()) } icon: { icon(context) }
                }
                DynamicIslandExpandedRegion(.trailing) {
                    Text(count(context)).font(.subheadline.monospacedDigit()).foregroundStyle(.secondary)
                }
                DynamicIslandExpandedRegion(.bottom) {
                    TaskRows(context: context).padding(.horizontal, 6).padding(.vertical, 4)
                }
            } compactLeading: {
                HStack(spacing: 3) {
                    icon(context)
                    if context.state.total > 1 && !context.isStale {
                        Text("\(context.state.total)").font(.caption.bold().monospacedDigit())
                    }
                }
            } compactTrailing: {
                Text(compactTitle(context)).font(.caption.weight(.semibold))
                    .lineLimit(1).frame(maxWidth: 65).privacySensitive()
            } minimal: {
                icon(context)
            }.widgetURL(URL(string: "tailagent://inbox")).keylineTint(.mint)
        }
    }
}
