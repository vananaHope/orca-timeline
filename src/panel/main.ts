// The Timeline panel's page: Orca wraps this module in a generated document.
import { addStyle, followTheme } from '../ui/dom'
import { start } from './app'
import { PANEL_CSS } from './style'

addStyle(PANEL_CSS)
followTheme()
start()
