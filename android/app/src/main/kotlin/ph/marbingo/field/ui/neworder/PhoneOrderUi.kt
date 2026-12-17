package ph.marbingo.field.ui.neworder

import androidx.compose.foundation.layout.*
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Phone
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import ph.marbingo.field.data.PhoneContact
import ph.marbingo.field.data.PhoneVia
import ph.marbingo.field.ui.*
import ph.marbingo.field.ui.theme.Mb

/** Photos step: the one way around the photo rule (docs/field-api.md "Phone orders"). */
@Composable
fun PhoneOrderOffer(onClick: () -> Unit, modifier: Modifier = Modifier) {
    MbCard(modifier.fillMaxWidth()) {
        SecondaryButton(
            "Order by phone or message", onClick, Modifier.fillMaxWidth(),
            icon = { Icon(Icons.Filled.Phone, contentDescription = null) },
        )
        Spacer(Modifier.height(6.dp))
        Text(
            "Not at the store? Book what they asked for by call, text, Viber or Messenger.",
            style = MaterialTheme.typography.bodySmall, color = Mb.Muted,
        )
    }
}

/** "By phone: Maria · Viber  [Change]" on the Items and Review steps. */
@Composable
fun PhoneLine(phone: PhoneContact, onChange: () -> Unit, modifier: Modifier = Modifier) {
    Row(modifier.fillMaxWidth().padding(start = 16.dp, end = 4.dp), verticalAlignment = Alignment.CenterVertically) {
        Icon(Icons.Filled.Phone, contentDescription = null, tint = Mb.Muted, modifier = Modifier.size(18.dp))
        Spacer(Modifier.width(8.dp))
        Text(
            "By phone: ${phone.name} · ${phone.via.label}", Modifier.weight(1f),
            style = MaterialTheme.typography.bodyMedium, maxLines = 1, overflow = androidx.compose.ui.text.style.TextOverflow.Ellipsis,
        )
        TextButton(onClick = onChange, modifier = Modifier.heightIn(min = 48.dp)) { Text("Change") }
    }
}

/**
 * Who ordered (pre-filled with the store's owner) and how: both required. [current] is set when changing an existing
 * phone order, which also offers "Take photos instead".
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun PhoneOrderDialog(
    ownerName: String?, current: PhoneContact?,
    onContinue: (String, PhoneVia) -> Unit, onDismiss: () -> Unit, onPhotosInstead: (() -> Unit)? = null,
) {
    var name by rememberSaveable { mutableStateOf(current?.name ?: ownerName.orEmpty()) }
    var via by rememberSaveable { mutableStateOf(current?.via) }
    val ok = name.isNotBlank() && via != null
    AlertDialog(
        onDismissRequest = onDismiss,
        containerColor = Mb.Surface,
        title = { Text("Order by phone or message") },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Text("Who ordered?", style = MaterialTheme.typography.titleSmall)
                MbField(name, { name = it.take(PhoneContact.MAX_NAME) }, "Name of the person who ordered")
                Text("How did they order?", style = MaterialTheme.typography.titleSmall)
                FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    PhoneVia.entries.forEach { v ->
                        FilterChip(
                            selected = via == v, onClick = { via = v }, label = { Text(v.label) },
                            modifier = Modifier.heightIn(min = 48.dp),
                            colors = FilterChipDefaults.filterChipColors(
                                selectedContainerColor = Mb.Accent, selectedLabelColor = Mb.Surface, containerColor = Mb.Surface, labelColor = Mb.Ink,
                            ),
                        )
                    }
                }
                onPhotosInstead?.let { TextButton(onClick = it, modifier = Modifier.heightIn(min = 48.dp)) { Text("Take photos instead") } }
            }
        },
        confirmButton = {
            TextButton(onClick = { onContinue(name, via!!) }, enabled = ok, modifier = Modifier.heightIn(min = 48.dp)) { Text("Continue") }
        },
        dismissButton = { TextButton(onClick = onDismiss, modifier = Modifier.heightIn(min = 48.dp)) { Text("Cancel") } },
    )
}
