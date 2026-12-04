package ph.marbingo.field.ui.tracking

/** A settings activity by package and class name. */
data class ComponentRef(val pkg: String, val cls: String)

/** Vendor "auto-start" / "protected apps" screens, tried in order. Pure so it can be unit-tested. */
object AutoStart {
    private val xiaomi = listOf(ComponentRef("com.miui.securitycenter", "com.miui.permcenter.autostart.AutoStartManagementActivity"))
    private val oppo = listOf(
        ComponentRef("com.coloros.safecenter", "com.coloros.safecenter.permission.startup.StartupAppListActivity"),
        ComponentRef("com.coloros.safecenter", "com.coloros.safecenter.startupapp.StartupAppListActivity"),
    )
    private val vivo = listOf(
        ComponentRef("com.vivo.permissionmanager", "com.vivo.permissionmanager.activity.BgStartUpManagerActivity"),
        ComponentRef("com.iqoo.secure", "com.iqoo.secure.ui.phoneoptimize.AddWhiteListActivity"),
    )
    private val huawei = listOf(
        ComponentRef("com.huawei.systemmanager", "com.huawei.systemmanager.startupmgr.ui.StartupNormalAppListActivity"),
        ComponentRef("com.huawei.systemmanager", "com.huawei.systemmanager.optimize.process.ProtectActivity"),
    )
    private val samsung = listOf(ComponentRef("com.samsung.android.lool", "com.samsung.android.sm.battery.ui.BatteryActivity"))
    private val oneplus = listOf(ComponentRef("com.oneplus.security", "com.oneplus.security.chainlaunch.view.ChainLaunchAppListActivity"))

    fun componentsFor(manufacturer: String): List<ComponentRef> = when (manufacturer.trim().lowercase()) {
        "xiaomi", "redmi", "poco" -> xiaomi
        "oppo", "realme" -> oppo
        "vivo" -> vivo
        "huawei", "honor" -> huawei
        "samsung" -> samsung
        "oneplus" -> oneplus
        else -> emptyList()
    }
}
