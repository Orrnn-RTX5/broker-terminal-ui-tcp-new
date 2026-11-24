// These services have no connected implementation in this terminal. Keep every
// entry point locked until the corresponding service/runtime is integrated.
export const unavailableTerminalTools = {
    agentsManager: 'Agents Manager is currently unavailable. No automation agents are connected.',
    taskManager: 'Task Manager is currently unavailable. No automation runtime is connected.',
    globalVariables: 'Global Variables is currently unavailable. No automation runtime is connected.',
    marketplace: 'RTX5 Marketplace is currently unavailable. The marketplace service is not connected.',
    signalsHub: 'RTX5 Signals Hub is currently unavailable. The signals service is not connected.',
    cloudHosting: 'RTX5 Cloud Hosting is currently unavailable. The hosting service is not connected.',
} as const;

export const unlockedTerminalTools = {
    strategyTester: 'Strategy Tester',
    scriptEditor: 'Script Editor',
} as const;

export type UnavailableTerminalToolKey = keyof typeof unavailableTerminalTools;
export type UnlockedTerminalToolKey = keyof typeof unlockedTerminalTools;

export function isUnavailableTerminalTool(tool: string): tool is UnavailableTerminalToolKey {
    return Object.prototype.hasOwnProperty.call(unavailableTerminalTools, tool);
}

export function lockedTerminalTool(tool: UnavailableTerminalToolKey | UnlockedTerminalToolKey) {
    if (isUnavailableTerminalTool(tool)) {
        return { disabled: true, unavailableReason: unavailableTerminalTools[tool] } as const;
    }
    return {
        disabled: true,
        unavailableReason: `${unlockedTerminalTools[tool]} opens from the application menu bar or bottom dock tabs.`,
    } as const;
}

// Bottom-dock sections from Mailbox through Experts have no connected service (News is connected).
// Keep the tabs visible and locked until that functionality exists.
export const unavailableDockSections = {
    Mailbox: 'Mailbox is currently unavailable.',
    Calendar: 'Calendar is currently unavailable.',
    Alerts: 'Alerts is currently unavailable.',
    Articles: 'Articles is currently unavailable.',
    'Code Base': 'Code Base is currently unavailable.',
    Experts: 'Experts is currently unavailable.',
} as const;

export function isUnavailableDockSection(tab: string): tab is keyof typeof unavailableDockSections {
    return Object.prototype.hasOwnProperty.call(unavailableDockSections, tab);
}
