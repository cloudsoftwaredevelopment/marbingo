package ph.marbingo.field.ui.visit

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import androidx.navigation.NavController
import kotlinx.coroutines.flow.*
import kotlinx.coroutines.launch
import ph.marbingo.field.data.Store
import ph.marbingo.field.ui.*
import ph.marbingo.field.ui.theme.Mb

/** "Log visit" from the store page: photos only, no order. */
class VisitViewModel(private val deps: UiDeps, storeUuid: String) : ViewModel() {
    val session = VisitSession(deps, viewModelScope)
    val store: StateFlow<Store?> = deps.stores.observe(storeUuid).stateIn(viewModelScope, SharingStarted.Eagerly, null)

    init {
        viewModelScope.launch { deps.stores.observe(storeUuid).filterNotNull().first().let { session.start(it) } }
    }

    /** Leaving: an empty visit is forgotten; one with photos is already saved and queued. */
    fun leave() = session.leave()
}

@Composable
fun VisitScreen(vm: VisitViewModel, nav: NavController) {
    val store by vm.store.collectAsState()
    val visit by vm.session.visit.collectAsState()
    val error by vm.session.error.collectAsState()
    var camera by rememberSaveable { mutableStateOf(false) }
    val count = visit?.photos?.size ?: 0
    fun close() { vm.leave(); nav.popBackStack() }

    if (camera) {
        BackHandler { camera = false }
        VisitCamera(count, onCaptured = vm.session::addCaptured, onFailed = { vm.session.failed(it); camera = false }, onClose = { camera = false })
        return
    }
    BackHandler { close() }
    DetailScaffold(
        title = "Store visit",
        onBack = ::close,
        bottomBar = {
            Surface(color = Mb.Surface, border = BorderStroke(1.dp, Mb.Line), modifier = Modifier.fillMaxWidth()) {
                Row(Modifier.navigationBarsPadding().padding(horizontal = 16.dp, vertical = 10.dp), verticalAlignment = Alignment.CenterVertically) {
                    Text(
                        if (count == 0) "No photos yet" else Fmt.plural(count, "photo") + " saved",
                        Modifier.weight(1f), style = MaterialTheme.typography.bodyMedium, color = Mb.Muted,
                    )
                    PrimaryButton("Done", ::close, enabled = count > 0)
                }
            }
        },
    ) {
        Column(Modifier.fillMaxSize()) {
            Text(
                store?.name ?: "", Modifier.padding(16.dp, 12.dp, 16.dp, 8.dp),
                style = MaterialTheme.typography.titleLarge,
            )
            VisitPhotosPanel(visit, error, onTake = { camera = true }, onRemove = vm.session::remove, modifier = Modifier.weight(1f))
        }
    }
}
