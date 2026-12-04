package ph.marbingo.field.ui.settings

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Print
import androidx.compose.material.icons.automirrored.filled.Logout
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import androidx.navigation.NavController
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.*
import kotlinx.coroutines.launch
import ph.marbingo.field.BuildConfig
import ph.marbingo.field.data.*
import ph.marbingo.field.ui.*
import ph.marbingo.field.ui.home.SyncCard
import ph.marbingo.field.ui.theme.Mb
import ph.marbingo.field.tracking.TrackingState
import ph.marbingo.field.ui.tracking.TrackingStatusCard
import ph.marbingo.field.ui.tracking.trackingSummary
import ph.marbingo.field.ui.theme.MbShapes
import ph.marbingo.field.ui.theme.MbType
import ph.marbingo.field.ui.update.UpdateAction
import ph.marbingo.field.ui.update.updateStatusText
import ph.marbingo.field.update.UpdateState

class SettingsViewModel(private val deps: UiDeps) : ViewModel() {
    val session: StateFlow<Session?> = deps.auth.session.stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), null)
    val sync: StateFlow<SyncStatus> = deps.sync.status
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), SyncStatus(null, 0, 0, false, null))

    val tracking: StateFlow<TrackingState?> = deps.tracking.state
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), null)

    val update: StateFlow<UpdateState> = deps.update.state
    val updateOffer: StateFlow<UpdateState.Available?> = deps.update.offer
    private val _checking = MutableStateFlow(false)
    val checking: StateFlow<Boolean> = _checking.asStateFlow()

    fun checkForUpdates() {
        if (_checking.value) return
        _checking.value = true
        viewModelScope.launch {
            try { deps.update.check(force = true) } finally { _checking.value = false }
        }
    }
    fun installUpdate() { viewModelScope.launch { deps.update.downloadAndInstall() } }
    fun openInstallSettings() = deps.update.openInstallSettings()

    private val _devices = MutableStateFlow<List<Pair<String, String>>>(emptyList())
    val devices: StateFlow<List<Pair<String, String>>> = _devices.asStateFlow()
    private val _selected = MutableStateFlow(deps.printer.selectedAddress)
    val selected: StateFlow<String?> = _selected.asStateFlow()

    private val _busy = MutableStateFlow(false)
    val busy: StateFlow<Boolean> = _busy.asStateFlow()
    private val _signOutStep = MutableStateFlow<SignOutStep>(SignOutStep.None)
    /** Which sign-out dialog is showing: the manager's code, or the "sign out anyway?" warning. */
    val signOutStep: StateFlow<SignOutStep> = _signOutStep.asStateFlow()
    /** Kept so "Sign out anyway" can retry with the same code (the server hasn't used it up). */
    private var enteredCode: String? = null
    private val _messages = MutableSharedFlow<String>(extraBufferCapacity = 4)
    val messages: SharedFlow<String> = _messages.asSharedFlow()

    /** Call once BLUETOOTH_CONNECT is granted. */
    fun refreshDevices() {
        try {
            _devices.value = deps.printer.pairedDevices()
            _selected.value = deps.printer.selectedAddress
        } catch (e: SecurityException) {
            _messages.tryEmit("Bluetooth permission is needed to list printers")
        } catch (e: Exception) {
            _messages.tryEmit(e.message ?: "Could not list paired devices")
        }
    }

    fun selectPrinter(address: String) {
        deps.printer.selectedAddress = address
        _selected.value = address
    }

    fun testPrint() {
        val s = session.value ?: return
        if (_busy.value) return
        if (deps.printer.selectedAddress == null) { _messages.tryEmit("Select a printer first"); return }
        _busy.value = true
        viewModelScope.launch {
            try {
                deps.printer.printTest(s)
                _messages.tryEmit("Test page sent")
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                _messages.tryEmit(e.message ?: "Test print failed")
            } finally {
                _busy.value = false
            }
        }
    }

    /** The Sign out button. Agents are asked for a code first; managers go straight through. */
    fun signOut() {
        if (_busy.value) return
        _busy.value = true
        enteredCode = null
        viewModelScope.launch {
            try {
                handle(deps.auth.signOut(null))
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                _messages.tryEmit(e.message ?: "Could not sign out")
            } finally {
                _busy.value = false
            }
        }
    }

    fun submitCode(code: String) {
        if (code.length != SIGN_OUT_CODE_LENGTH || (_signOutStep.value as? SignOutStep.Code)?.busy == true) return
        enteredCode = code
        send(code, force = false)
    }

    /** "Sign out anyway": same code, but lose what hasn't been sent. */
    fun forceSignOut() {
        val code = enteredCode
        send(code, force = true)
    }

    private fun send(code: String?, force: Boolean) {
        // An agent's code dialog shows "Signing out..." meanwhile (a forced retry too, so it can't be pressed twice).
        // A manager (no code) has no code dialog: the Sign out button just stays busy.
        _signOutStep.value = if (code != null) SignOutStep.Code(busy = true, error = null) else SignOutStep.None
        _busy.value = true
        viewModelScope.launch {
            try {
                handle(deps.auth.signOut(code, force))
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                val text = e.message ?: "Could not sign out"
                if (code != null) _signOutStep.value = SignOutStep.Code(busy = false, error = text) else _messages.tryEmit(text)
            } finally {
                _busy.value = false
            }
        }
    }

    private suspend fun handle(result: SignOutResult) {
        _signOutStep.value = when (result) {
            SignOutResult.Done -> SignOutStep.None
            SignOutResult.NeedsCode -> SignOutStep.Code(busy = false, error = null)
            is SignOutResult.UnsentWork -> SignOutStep.Unsent(refusalText(deps.sync.status.first()))
            is SignOutResult.WrongCode -> codeError("Wrong code. ${Fmt.plural(result.remaining, "try", "tries")} left.")
            SignOutResult.Locked -> codeError("Too many wrong tries. Ask your manager for a new code.")
            SignOutResult.NoCode -> codeError("This code is no longer valid. Ask your manager for a new one.")
            SignOutResult.Offline -> codeError("No connection. Signing out needs a connection, try again when you have signal.")
            is SignOutResult.Failed -> codeError(result.message)
        }
    }

    private fun codeError(text: String) = SignOutStep.Code(busy = false, error = text)

    fun dismissSignOut() {
        enteredCode = null
        _signOutStep.value = SignOutStep.None
    }

    companion object {
        const val SIGN_OUT_CODE_LENGTH = 6

        fun refusalText(st: SyncStatus): String {
            val what = when {
                st.waitingOrders > 0 && st.waitingStores > 0 ->
                    "${Fmt.plural(st.waitingOrders, "order")} and ${Fmt.plural(st.waitingStores, "store")} haven't"
                st.waitingOrders > 0 -> "${Fmt.plural(st.waitingOrders, "order")} ${if (st.waitingOrders == 1) "hasn't" else "haven't"}"
                st.waitingStores > 0 -> "${Fmt.plural(st.waitingStores, "store")} ${if (st.waitingStores == 1) "hasn't" else "haven't"}"
                st.waitingPhotos > 0 -> "${Fmt.plural(st.waitingPhotos, "visit photo")} ${if (st.waitingPhotos == 1) "hasn't" else "haven't"}"
                st.waitingVisits > 0 -> "${Fmt.plural(st.waitingVisits, "store visit")} ${if (st.waitingVisits == 1) "hasn't" else "haven't"}"
                st.waitingLocation > 0 -> "${Fmt.plural(st.waitingLocation, "location point")} ${if (st.waitingLocation == 1) "hasn't" else "haven't"}"
                else -> "Some data hasn't"
            }
            val other = st.waitingOrders + st.waitingStores + st.waitingPhotos + st.waitingVisits
            if (st.waitingLocation > 0 && other == 0) return "$what been sent yet. Sign out anyway and lose them?"
            // Signing out anyway also deletes the GPS points: say so even when something else leads the message.
            val plusGps = if (st.waitingLocation > 0) ", and ${Fmt.plural(st.waitingLocation, "location point")} ${if (st.waitingLocation == 1) "hasn't" else "haven't"} been sent" else ""
            return "$what synced yet$plusGps. Sign out anyway and lose them?"
        }
    }
}

@Composable
fun SettingsScreen(vm: SettingsViewModel, nav: NavController) {
    val session by vm.session.collectAsState()
    val sync by vm.sync.collectAsState()
    val devices by vm.devices.collectAsState()
    val selected by vm.selected.collectAsState()
    val busy by vm.busy.collectAsState()
    val signOutStep by vm.signOutStep.collectAsState()
    val tracking by vm.tracking.collectAsState()
    val updateState by vm.update.collectAsState()
    val updateOffer by vm.updateOffer.collectAsState()
    val checkingUpdate by vm.checking.collectAsState()
    val snackbar = remember { SnackbarHostState() }
    var btGranted by remember { mutableStateOf(false) }
    val requestBt = rememberBluetoothPermission { granted ->
        btGranted = granted
        if (granted) vm.refreshDevices()
    }
    val requestBtForTest = rememberBluetoothPermission { granted -> if (granted) vm.testPrint() }

    LaunchedEffect(Unit) { requestBt() }
    LaunchedEffect(vm) { vm.messages.collect { snackbar.showSnackbar(it) } }

    MainScaffold(nav, Routes.SETTINGS, "Settings", snackbarHost = { SnackbarHost(snackbar) }) {
        Column(
            Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            session?.let { s ->
                MbCard(Modifier.fillMaxWidth()) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        ShopMark(s.shopMark, 48.dp)
                        Spacer(Modifier.width(14.dp))
                        Column(Modifier.weight(1f)) {
                            Text(s.name, style = MaterialTheme.typography.titleMedium)
                            Text(s.shopName, style = MaterialTheme.typography.bodyMedium, color = Mb.Muted)
                        }
                        Chip(s.role.lowercase().replaceFirstChar { it.uppercase() }, Tone.Good)
                    }
                }
            }

            ScreenTitle("Printer")
            MbCard(Modifier.fillMaxWidth()) {
                Text(
                    "Pair the printer in Android Bluetooth settings first.",
                    style = MaterialTheme.typography.bodyMedium, color = Mb.Muted,
                )
                Spacer(Modifier.height(8.dp))
                if (devices.isEmpty()) {
                    Text(
                        if (btGranted) "No paired Bluetooth devices found." else "Allow Bluetooth access to see paired printers.",
                        style = MaterialTheme.typography.bodyMedium,
                    )
                }
                Column(Modifier.selectableGroup()) {
                    devices.forEach { (name, address) ->
                        Row(
                            Modifier.fillMaxWidth().heightIn(min = 56.dp)
                                .selectable(selected = address == selected, onClick = { vm.selectPrinter(address) }, role = Role.RadioButton),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            RadioButton(
                                selected = address == selected, onClick = null,
                                colors = RadioButtonDefaults.colors(selectedColor = Mb.Accent),
                            )
                            Spacer(Modifier.width(12.dp))
                            Column {
                                Text(name, style = MaterialTheme.typography.titleSmall)
                                Text(address, style = MbType.monoSmall, color = Mb.Muted)
                            }
                        }
                    }
                }
                Spacer(Modifier.height(8.dp))
                Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    SecondaryButton("Refresh list", { requestBt() })
                    PrimaryButton(
                        "Test print", { requestBtForTest() },
                        enabled = selected != null && !busy,
                        icon = { Icon(Icons.Filled.Print, contentDescription = null) },
                    )
                }
            }

            ScreenTitle("Location sharing")
            tracking?.let { t ->
                TrackingStatusCard(t, onClick = { nav.navigate(Routes.trackingSetup()) })
                Text(
                    "Shared only during work hours (${t.schedule.fullLabel()}). Tap to review permissions.",
                    style = MaterialTheme.typography.bodySmall, color = Mb.Muted,
                )
                t.lastError?.takeIf { t.inHoursNow }?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = Mb.Danger) }
            }

            ScreenTitle("Sync status")
            SyncCard(sync)
            Text(
                "Syncs by itself. To retry now, pull down on Home.",
                style = MaterialTheme.typography.bodySmall, color = Mb.Muted,
            )

            ScreenTitle("About")
            MbCard(Modifier.fillMaxWidth()) {
                Row {
                    Text("App version", Modifier.weight(1f), style = MaterialTheme.typography.bodyMedium)
                    Text("${BuildConfig.VERSION_NAME} (${BuildConfig.VERSION_CODE})", style = MbType.mono)
                }
                Spacer(Modifier.height(6.dp))
                if (updateOffer == null || updateState !is UpdateState.Failed) { // with an offer, UpdateAction shows the error itself
                    Text(
                        updateStatusText(updateState), style = MaterialTheme.typography.bodyMedium,
                        color = if (updateState is UpdateState.Failed) Mb.Danger else Mb.Muted,
                    )
                }
                Spacer(Modifier.height(10.dp))
                if (updateOffer != null) {
                    UpdateAction(updateState, vm::installUpdate, vm::openInstallSettings)
                } else {
                    SecondaryButton("Check for updates", vm::checkForUpdates, enabled = !checkingUpdate)
                }
            }

            OutlinedButton(
                onClick = vm::signOut,
                enabled = !busy,
                modifier = Modifier.fillMaxWidth().heightIn(min = 52.dp),
                shape = MbShapes.Control,
                border = androidx.compose.foundation.BorderStroke(1.dp, Mb.Danger),
                colors = ButtonDefaults.outlinedButtonColors(contentColor = Mb.Danger),
            ) {
                Icon(Icons.AutoMirrored.Filled.Logout, contentDescription = null)
                Spacer(Modifier.width(8.dp))
                Text("Sign out")
            }
        }
    }

    when (val step = signOutStep) {
        SignOutStep.None -> {}
        is SignOutStep.Code -> SignOutCodeDialog(step, onSubmit = vm::submitCode, onDismiss = vm::dismissSignOut)
        is SignOutStep.Unsent -> AlertDialog(
            onDismissRequest = vm::dismissSignOut,
            containerColor = Mb.Surface,
            title = { Text("Sign out?") },
            text = { Text(step.text) },
            confirmButton = {
                TextButton(onClick = vm::forceSignOut, modifier = Modifier.heightIn(min = 48.dp)) {
                    Text("Sign out anyway", color = Mb.Danger)
                }
            },
            dismissButton = { TextButton(onClick = vm::dismissSignOut, modifier = Modifier.heightIn(min = 48.dp)) { Text("Stay signed in") } },
        )
    }
}

@Composable
private fun SignOutCodeDialog(step: SignOutStep.Code, onSubmit: (String) -> Unit, onDismiss: () -> Unit) {
    var code by remember { mutableStateOf("") }
    val ready = code.length == SettingsViewModel.SIGN_OUT_CODE_LENGTH && !step.busy
    AlertDialog(
        onDismissRequest = { if (!step.busy) onDismiss() },
        containerColor = Mb.Surface,
        title = { Text("Sign-out code") },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                Text("Call your manager for a sign-out code. Signing out needs a connection.")
                MbField(
                    code,
                    { v -> code = v.filter { it.isDigit() }.take(SettingsViewModel.SIGN_OUT_CODE_LENGTH) },
                    "6-digit code",
                    keyboardOptions = androidx.compose.foundation.text.KeyboardOptions(keyboardType = androidx.compose.ui.text.input.KeyboardType.NumberPassword),
                    isError = step.error != null,
                    supportingText = step.error,
                )
            }
        },
        confirmButton = {
            TextButton(onClick = { onSubmit(code) }, enabled = ready, modifier = Modifier.heightIn(min = 48.dp)) {
                Text(if (step.busy) "Signing out..." else "Sign out", color = if (ready) Mb.Danger else Mb.Muted)
            }
        },
        dismissButton = { TextButton(onClick = onDismiss, enabled = !step.busy, modifier = Modifier.heightIn(min = 48.dp)) { Text("Cancel") } },
    )
}

/** Which sign-out dialog is open. */
sealed class SignOutStep {
    object None : SignOutStep()
    data class Code(val busy: Boolean, val error: String?) : SignOutStep()
    data class Unsent(val text: String) : SignOutStep()
}
