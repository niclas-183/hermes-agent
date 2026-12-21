import { describe, expect, it } from 'vitest'

import { movedSettingsTabRedirect } from './moved-tabs'
import { SETTING_IDS } from './settings-manifest'

describe('movedSettingsTabRedirect', () => {
  it('sends the retired Settings MCP tab to Capabilities, keeping the row selector', () => {
    expect(movedSettingsTabRedirect('?tab=mcp&server=github')).toBe('/capabilities?tab=connectors&server=github')
  })

  it('lands the old Keyboard Shortcuts › Appshots subpage on the Appshots page, keeping the rest of the link', () => {
    expect(movedSettingsTabRedirect('?tab=keybinds&page=screen-capture')).toBe('/settings?tab=appshots')
    expect(movedSettingsTabRedirect('?tab=keybinds&page=screen-capture&field=x.y')).toBe(
      '/settings?tab=appshots&field=x.y'
    )
    // The highlighted row follows under the id the Appshots page gives it.
    expect(movedSettingsTabRedirect('?setting=keybinds.screenshot&tab=keybinds&page=screen-capture')).toBe(
      `/settings?setting=${SETTING_IDS.appshots.screenshot}&tab=appshots`
    )
    // The shortcuts page itself and its HUD subpage stay where they are.
    expect(movedSettingsTabRedirect('?tab=keybinds')).toBeNull()
    expect(movedSettingsTabRedirect('?tab=keybinds&page=hud-gesture')).toBeNull()
  })

  it('leaves live Settings tabs alone', () => {
    // `tab=plugins` is live again: Settings ▸ Plugins hosts every plugin's
    // own settings pages (the inventory stays in Capabilities ▸ Plugins).
    expect(movedSettingsTabRedirect('?tab=plugins&plugin=agent%3Anotes')).toBeNull()
    expect(movedSettingsTabRedirect('?tab=providers&pview=keys')).toBeNull()
    expect(movedSettingsTabRedirect('')).toBeNull()
  })
})
