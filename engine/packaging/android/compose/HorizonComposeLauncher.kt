package dev.horizon.android.compose

import android.graphics.Typeface
import android.os.Build
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AssistChip
import androidx.compose.material3.AssistChipDefaults
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.ElevatedCard
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.FilterChip
import androidx.compose.material3.FilterChipDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.NavigationRail
import androidx.compose.material3.NavigationRailItem
import androidx.compose.material3.NavigationRailItemDefaults
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.SegmentedButton
import androidx.compose.material3.SegmentedButtonDefaults
import androidx.compose.material3.SingleChoiceSegmentedButtonRow
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.dynamicDarkColorScheme
import androidx.compose.material3.dynamicLightColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

private const val HORIZON_DISCORD_URL = "https://discord.gg/CjyWBu2mC7"
private const val HORIZON_GITHUB_URL = "https://github.com/GoyDevv/Horizon-Android"

private val PixelCardShape = RoundedCornerShape(8.dp)
private val PixelButtonShape = RoundedCornerShape(6.dp)
private val PixelChipShape = RoundedCornerShape(6.dp)
private val PixelBorderWidth = 2.dp

private val ObsidianBg = Color(0xFF0A0E14)
private val ObsidianSurface = Color(0xFF131A24)
private val ObsidianSurfaceElevated = Color(0xFF1B2533)
private val ObsidianBorder = Color(0xFF2D3E52)
private val EmeraldPrimary = Color(0xFF34D399)
private val EmeraldContainer = Color(0xFF0E3A2B)
private val EmeraldOnPrimary = Color(0xFF052418)
private val DiamondAccent = Color(0xFF38BDF8)
private val DiamondContainer = Color(0xFF0E2C3E)
private val ObsidianText = Color(0xFFF4F7FB)
private val ObsidianMuted = Color(0xFFA9BACB)

private val RendererPresets = listOf(
    "Vulkan / compatibility",
    "Vulkan",
    "OpenGL ES (Experimental)",
)

private val FpsPresets = listOf(
    "Max Uncapped (260)",
    "120 Hz Balanced",
    "60 Hz Battery",
)

/**
 * Crisp Minecraft-native pixel font loader for Horizon Android.
 * Prioritizes bundled Monocraft / Minecraft TTF assets before falling back
 * to PixelifySans and system monospace.
 */
@Composable
fun rememberMinecraftFontFamily(): FontFamily {
    val context = LocalContext.current
    return remember(context) {
        val assetPaths = listOf(
            "fonts/Monocraft.ttf",
            "fonts/Monocraft-SemiBold.ttf",
            "fonts/Monocraft-Bold.ttf",
            "fonts/Minecraft.ttf",
            "fonts/Minecraftia.ttf",
            "Monocraft.ttf",
            "fonts/PixelifySans-Medium.ttf",
            "fonts/PixelifySans-SemiBold.ttf",
            "fonts/PixelifySans-Bold.ttf",
            "PixelifySans-Medium.ttf",
        )
        assetPaths.firstNotNullOfOrNull { path ->
            runCatching { FontFamily(Typeface.createFromAsset(context.assets, path)) }.getOrNull()
        } ?: FontFamily.Monospace
    }
}

/**
 * Compatibility alias delegating to the crisp Minecraft font loader (`rememberMinecraftFontFamily`).
 */
@Composable
fun rememberPixelifySansFontFamily(): FontFamily = rememberMinecraftFontFamily()

fun buildHorizonPixelTypography(pixelFamily: FontFamily): Typography = Typography(
    displayLarge = TextStyle(
        fontFamily = pixelFamily,
        fontWeight = FontWeight.Bold,
        fontSize = 34.sp,
        lineHeight = 42.sp,
        letterSpacing = 0.sp,
    ),
    displayMedium = TextStyle(
        fontFamily = pixelFamily,
        fontWeight = FontWeight.Bold,
        fontSize = 26.sp,
        lineHeight = 34.sp,
    ),
    displaySmall = TextStyle(
        fontFamily = pixelFamily,
        fontWeight = FontWeight.SemiBold,
        fontSize = 22.sp,
        lineHeight = 28.sp,
    ),
    headlineLarge = TextStyle(
        fontFamily = pixelFamily,
        fontWeight = FontWeight.Bold,
        fontSize = 24.sp,
        lineHeight = 32.sp,
    ),
    headlineMedium = TextStyle(
        fontFamily = pixelFamily,
        fontWeight = FontWeight.SemiBold,
        fontSize = 21.sp,
        lineHeight = 28.sp,
    ),
    headlineSmall = TextStyle(
        fontFamily = pixelFamily,
        fontWeight = FontWeight.SemiBold,
        fontSize = 18.sp,
        lineHeight = 24.sp,
    ),
    titleLarge = TextStyle(
        fontFamily = pixelFamily,
        fontWeight = FontWeight.SemiBold,
        fontSize = 18.sp,
        lineHeight = 24.sp,
    ),
    titleMedium = TextStyle(
        fontFamily = pixelFamily,
        fontWeight = FontWeight.SemiBold,
        fontSize = 15.sp,
        lineHeight = 22.sp,
    ),
    titleSmall = TextStyle(
        fontFamily = pixelFamily,
        fontWeight = FontWeight.Medium,
        fontSize = 14.sp,
        lineHeight = 20.sp,
    ),
    bodyLarge = TextStyle(
        fontFamily = pixelFamily,
        fontWeight = FontWeight.Normal,
        fontSize = 15.sp,
        lineHeight = 22.sp,
    ),
    bodyMedium = TextStyle(
        fontFamily = pixelFamily,
        fontWeight = FontWeight.Normal,
        fontSize = 13.5.sp,
        lineHeight = 20.sp,
    ),
    bodySmall = TextStyle(
        fontFamily = pixelFamily,
        fontWeight = FontWeight.Normal,
        fontSize = 12.sp,
        lineHeight = 18.sp,
    ),
    labelLarge = TextStyle(
        fontFamily = pixelFamily,
        fontWeight = FontWeight.SemiBold,
        fontSize = 13.5.sp,
        lineHeight = 18.sp,
    ),
    labelMedium = TextStyle(
        fontFamily = pixelFamily,
        fontWeight = FontWeight.Medium,
        fontSize = 12.sp,
        lineHeight = 16.sp,
    ),
    labelSmall = TextStyle(
        fontFamily = pixelFamily,
        fontWeight = FontWeight.Medium,
        fontSize = 11.sp,
        lineHeight = 15.sp,
    ),
)

private val ObsidianMinecraftDarkScheme = darkColorScheme(
    primary = EmeraldPrimary,
    onPrimary = EmeraldOnPrimary,
    primaryContainer = EmeraldContainer,
    onPrimaryContainer = Color(0xFFD1FAE5),
    secondary = DiamondAccent,
    onSecondary = Color(0xFF042233),
    secondaryContainer = DiamondContainer,
    onSecondaryContainer = Color(0xFFD8F3FF),
    tertiary = DiamondAccent,
    onTertiary = Color(0xFF042233),
    background = ObsidianBg,
    surface = ObsidianSurface,
    surfaceVariant = ObsidianSurfaceElevated,
    onBackground = ObsidianText,
    onSurface = ObsidianText,
    onSurfaceVariant = ObsidianMuted,
    outline = ObsidianBorder,
)

enum class HorizonDestination(val label: String) {
    Play("Play"),
    Mods("Mods"),
    Packs("Resource Pack"),
    Shaders("Shaders"),
    Compiler("Compiler"),
    Installed("Installed"),
    Settings("Settings"),
    Skins("Skins"),
}

enum class HorizonCompilerMode(val label: String) {
    JarMod("Java .jar -> Horizon"),
    Modpack("Modpack (.mrpack)"),
    DataPackUpgrade("26.3 Data Pack"),
    NativeSoBuild("Native .so Build"),
}

@Composable
fun HorizonMaterialYouTheme(
    darkTheme: Boolean = true,
    dynamicColor: Boolean = false,
    content: @Composable () -> Unit,
) {
    val context = LocalContext.current
    val pixelFontFamily = rememberMinecraftFontFamily()
    val pixelTypography = remember(pixelFontFamily) {
        buildHorizonPixelTypography(pixelFontFamily)
    }
    val colorScheme = when {
        dynamicColor && Build.VERSION.SDK_INT >= Build.VERSION_CODES.S -> {
            if (darkTheme) dynamicDarkColorScheme(context) else dynamicLightColorScheme(context)
        }
        darkTheme -> ObsidianMinecraftDarkScheme
        else -> lightColorScheme()
    }
    MaterialTheme(
        colorScheme = colorScheme,
        typography = pixelTypography,
        content = content,
    )
}

@Composable
fun AnimatedMaterialYouAuroraBackground(modifier: Modifier = Modifier) {
    val scheme = MaterialTheme.colorScheme
    val transition = rememberInfiniteTransition(label = "obsidian_emerald_ambient")
    val phaseA by transition.animateFloat(
        initialValue = 0f,
        targetValue = 1f,
        animationSpec = infiniteRepeatable(
            animation = tween(durationMillis = 8400, easing = FastOutSlowInEasing),
            repeatMode = RepeatMode.Reverse,
        ),
        label = "phaseA",
    )
    val phaseB by transition.animateFloat(
        initialValue = 1f,
        targetValue = 0f,
        animationSpec = infiniteRepeatable(
            animation = tween(durationMillis = 10400, easing = FastOutSlowInEasing),
            repeatMode = RepeatMode.Reverse,
        ),
        label = "phaseB",
    )

    Canvas(modifier = modifier.fillMaxSize().background(scheme.background)) {
        drawCircle(
            brush = Brush.radialGradient(
                colors = listOf(scheme.primary.copy(alpha = 0.14f), Color.Transparent),
                center = Offset(size.width * (0.78f - 0.14f * phaseA), size.height * (0.18f + 0.10f * phaseB)),
                radius = size.minDimension * 0.62f,
            ),
        )
        drawCircle(
            brush = Brush.radialGradient(
                colors = listOf(scheme.secondary.copy(alpha = 0.12f), Color.Transparent),
                center = Offset(size.width * (0.22f + 0.14f * phaseB), size.height * (0.82f - 0.10f * phaseA)),
                radius = size.minDimension * 0.58f,
            ),
        )
    }
}

@Composable
fun HorizonArchiveMigrationNoticeCard(
    onJoinDiscord: () -> Unit,
    modifier: Modifier = Modifier,
) {
    Card(
        modifier = modifier.fillMaxWidth(),
        shape = PixelCardShape,
        border = BorderStroke(PixelBorderWidth, MaterialTheme.colorScheme.secondary),
        colors = CardDefaults.cardColors(
            containerColor = MaterialTheme.colorScheme.secondaryContainer.copy(alpha = 0.96f),
        ),
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 14.dp, vertical = 12.dp),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Column(
                modifier = Modifier
                    .weight(1f)
                    .padding(end = 12.dp),
                verticalArrangement = Arrangement.spacedBy(3.dp),
            ) {
                Text(
                    text = "ARCHIVING SOON • MOVING TO DIAMOND LAUNCHER",
                    style = MaterialTheme.typography.labelLarge,
                    color = MaterialTheme.colorScheme.secondary,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                Text(
                    text = "Horizon Android will soon be archived and replaced by Diamond Launcher.",
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSecondaryContainer,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            Button(
                onClick = onJoinDiscord,
                modifier = Modifier.heightIn(min = 44.dp),
                shape = PixelButtonShape,
                colors = ButtonDefaults.buttonColors(
                    containerColor = MaterialTheme.colorScheme.primary,
                    contentColor = MaterialTheme.colorScheme.onPrimary,
                ),
                contentPadding = PaddingValues(horizontal = 16.dp, vertical = 10.dp),
            ) {
                Text(
                    text = "Join Discord",
                    style = MaterialTheme.typography.labelLarge,
                )
            }
        }
    }
}

@Composable
fun HorizonComposeLauncherApp(
    playerName: String = "byzindian",
    profileNumber: Int = 1,
    activeModsCount: Int = 12,
    onLaunchGame: () -> Unit = {},
    onOpenControlEditor: () -> Unit = {},
    onRunPortPackCompiler: (HorizonCompilerMode, String) -> Unit = { _, _ -> },
    onCycleRenderer: (String) -> Unit = {},
    onCycleFpsPreset: (String) -> Unit = {},
    onSelectProfile: (Int) -> Unit = {},
    onOpenUrl: ((String) -> Unit)? = null,
) {
    HorizonMaterialYouTheme {
        val uriHandler = LocalUriHandler.current
        val openLink: (String) -> Unit = { url ->
            if (onOpenUrl != null) {
                onOpenUrl(url)
            } else {
                runCatching { uriHandler.openUri(url) }
            }
        }

        var currentPage by remember { mutableStateOf(HorizonDestination.Play) }
        var compilerMode by remember { mutableStateOf(HorizonCompilerMode.JarMod) }
        var compilerQuery by remember { mutableStateOf("") }
        var selectedProfile by remember(profileNumber) { mutableIntStateOf(profileNumber.coerceIn(1, 5)) }
        var rendererIdx by remember { mutableIntStateOf(0) }
        var fpsIdx by remember { mutableIntStateOf(0) }

        val activeRenderer = RendererPresets[rendererIdx % RendererPresets.size]
        val activeFps = FpsPresets[fpsIdx % FpsPresets.size]

        val cycleRenderer = {
            rendererIdx = (rendererIdx + 1) % RendererPresets.size
            onCycleRenderer(RendererPresets[rendererIdx])
        }
        val cycleFps = {
            fpsIdx = (fpsIdx + 1) % FpsPresets.size
            onCycleFpsPreset(FpsPresets[fpsIdx])
        }
        val cycleProfile = {
            selectedProfile = (selectedProfile % 5) + 1
            onSelectProfile(selectedProfile)
        }

        Box(modifier = Modifier.fillMaxSize()) {
            AnimatedMaterialYouAuroraBackground()

            Row(modifier = Modifier.fillMaxSize().padding(12.dp)) {
                // Left Obsidian Minecraft NavigationRail with crisp 2dp border & >= 44dp touch targets
                NavigationRail(
                    modifier = Modifier
                        .fillMaxHeight()
                        .width(176.dp)
                        .clip(PixelCardShape)
                        .border(PixelBorderWidth, MaterialTheme.colorScheme.outline, PixelCardShape),
                    containerColor = MaterialTheme.colorScheme.surface.copy(alpha = 0.96f),
                ) {
                    Column(
                        modifier = Modifier
                            .fillMaxHeight()
                            .verticalScroll(rememberScrollState())
                            .padding(vertical = 8.dp, horizontal = 6.dp),
                        verticalArrangement = Arrangement.spacedBy(4.dp),
                    ) {
                        Column(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(horizontal = 8.dp, vertical = 6.dp),
                            verticalArrangement = Arrangement.spacedBy(2.dp),
                        ) {
                            Text(
                                text = "HORIZON",
                                style = MaterialTheme.typography.titleMedium,
                                color = MaterialTheme.colorScheme.primary,
                            )
                            Text(
                                text = "$playerName • P$selectedProfile",
                                style = MaterialTheme.typography.labelMedium,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }

                        HorizonDestination.entries.forEach { dest ->
                            val selected = currentPage == dest
                            NavigationRailItem(
                                modifier = Modifier.heightIn(min = 44.dp),
                                selected = selected,
                                onClick = { currentPage = dest },
                                icon = {
                                    Box(
                                        modifier = Modifier
                                            .size(8.dp)
                                            .background(
                                                if (selected) MaterialTheme.colorScheme.primary
                                                else MaterialTheme.colorScheme.outline,
                                            ),
                                    )
                                },
                                label = {
                                    Text(
                                        text = dest.label,
                                        style = MaterialTheme.typography.labelLarge,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                },
                                colors = NavigationRailItemDefaults.colors(
                                    selectedIconColor = MaterialTheme.colorScheme.primary,
                                    selectedTextColor = MaterialTheme.colorScheme.onSurface,
                                    unselectedIconColor = MaterialTheme.colorScheme.onSurfaceVariant,
                                    unselectedTextColor = MaterialTheme.colorScheme.onSurfaceVariant,
                                    indicatorColor = MaterialTheme.colorScheme.primaryContainer,
                                ),
                            )
                        }
                    }
                }

                Spacer(modifier = Modifier.width(14.dp))

                // Main Content Area with Spring AnimatedContent
                AnimatedContent(
                    targetState = currentPage,
                    transitionSpec = {
                        fadeIn(animationSpec = spring(stiffness = Spring.StiffnessMediumLow)) togetherWith
                            fadeOut(animationSpec = tween(140))
                    },
                    modifier = Modifier.weight(1f).fillMaxHeight(),
                    label = "page_content",
                ) { page ->
                    when (page) {
                        HorizonDestination.Play -> HorizonPlayDashboard(
                            profileNumber = selectedProfile,
                            activeModsCount = activeModsCount,
                            rendererLabel = activeRenderer,
                            fpsLabel = activeFps,
                            onLaunchGame = onLaunchGame,
                            onSelectProfile = cycleProfile,
                            onCycleRenderer = cycleRenderer,
                            onCycleFps = cycleFps,
                            onOpenControlEditor = onOpenControlEditor,
                            onOpenCompiler = { currentPage = HorizonDestination.Compiler },
                            onOpenMods = { currentPage = HorizonDestination.Mods },
                            onJoinDiscord = { openLink(HORIZON_DISCORD_URL) },
                            onOpenGitHub = { openLink(HORIZON_GITHUB_URL) },
                        )
                        HorizonDestination.Compiler -> HorizonCompilerWorkbench(
                            mode = compilerMode,
                            onModeChange = { compilerMode = it },
                            query = compilerQuery,
                            onQueryChange = { compilerQuery = it },
                            onExecute = { onRunPortPackCompiler(compilerMode, compilerQuery) },
                        )
                        HorizonDestination.Settings -> HorizonSettingsOverview(
                            playerName = playerName,
                            profileNumber = selectedProfile,
                            rendererLabel = activeRenderer,
                            fpsLabel = activeFps,
                            onCycleRenderer = cycleRenderer,
                            onCycleFps = cycleFps,
                            onSelectProfile = cycleProfile,
                            onOpenControlEditor = onOpenControlEditor,
                            onJoinDiscord = { openLink(HORIZON_DISCORD_URL) },
                        )
                        else -> HorizonCatalogPanel(
                            destination = page,
                            activeModsCount = activeModsCount,
                            onOpenCompiler = { currentPage = HorizonDestination.Compiler },
                            onOpenSettings = { currentPage = HorizonDestination.Settings },
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun HorizonPlayDashboard(
    profileNumber: Int,
    activeModsCount: Int,
    rendererLabel: String,
    fpsLabel: String,
    onLaunchGame: () -> Unit,
    onSelectProfile: () -> Unit,
    onCycleRenderer: () -> Unit,
    onCycleFps: () -> Unit,
    onOpenControlEditor: () -> Unit,
    onOpenCompiler: () -> Unit,
    onOpenMods: () -> Unit,
    onJoinDiscord: () -> Unit,
    onOpenGitHub: () -> Unit,
) {
    Column(
        modifier = Modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState()),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        // 1. Hero Banner ElevatedCard with crisp 2dp obsidian/emerald frame & interactive config chips
        ElevatedCard(
            modifier = Modifier
                .fillMaxWidth()
                .border(PixelBorderWidth, MaterialTheme.colorScheme.outline, PixelCardShape),
            shape = PixelCardShape,
            colors = CardDefaults.elevatedCardColors(
                containerColor = MaterialTheme.colorScheme.surface,
            ),
        ) {
            Column(modifier = Modifier.padding(16.dp)) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Column(modifier = Modifier.weight(1f).padding(end = 12.dp)) {
                        Text(
                            text = "Ready to play",
                            style = MaterialTheme.typography.headlineMedium,
                            color = MaterialTheme.colorScheme.onSurface,
                        )
                        Spacer(modifier = Modifier.height(2.dp))
                        Text(
                            text = "Minecraft 26.3 • Profile $profileNumber • $rendererLabel",
                            style = MaterialTheme.typography.bodyMedium,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                    Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                        Button(
                            onClick = onLaunchGame,
                            modifier = Modifier.heightIn(min = 44.dp),
                            shape = RoundedCornerShape(
                                topStart = 6.dp,
                                bottomStart = 6.dp,
                                topEnd = 2.dp,
                                bottomEnd = 2.dp,
                            ),
                            colors = ButtonDefaults.buttonColors(
                                containerColor = MaterialTheme.colorScheme.primary,
                                contentColor = MaterialTheme.colorScheme.onPrimary,
                            ),
                        ) {
                            Text("Play Minecraft 26.3", style = MaterialTheme.typography.labelLarge)
                        }
                        FilledTonalButton(
                            onClick = onSelectProfile,
                            modifier = Modifier.heightIn(min = 44.dp),
                            shape = RoundedCornerShape(
                                topStart = 2.dp,
                                bottomStart = 2.dp,
                                topEnd = 6.dp,
                                bottomEnd = 6.dp,
                            ),
                        ) {
                            Text("Profile $profileNumber ▾", style = MaterialTheme.typography.labelLarge)
                        }
                    }
                }
                Spacer(modifier = Modifier.height(12.dp))
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    FilterChip(
                        modifier = Modifier.heightIn(min = 44.dp),
                        selected = true,
                        onClick = onCycleRenderer,
                        shape = PixelChipShape,
                        border = FilterChipDefaults.filterChipBorder(
                            enabled = true,
                            selected = true,
                            selectedBorderColor = MaterialTheme.colorScheme.primary,
                            selectedBorderWidth = PixelBorderWidth,
                        ),
                        label = {
                            Text(
                                text = "Renderer: $rendererLabel",
                                style = MaterialTheme.typography.labelMedium,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                        },
                    )
                    FilterChip(
                        modifier = Modifier.heightIn(min = 44.dp),
                        selected = true,
                        onClick = onCycleFps,
                        shape = PixelChipShape,
                        border = FilterChipDefaults.filterChipBorder(
                            enabled = true,
                            selected = true,
                            selectedBorderColor = MaterialTheme.colorScheme.secondary,
                            selectedBorderWidth = PixelBorderWidth,
                        ),
                        label = {
                            Text(
                                text = "FPS: $fpsLabel",
                                style = MaterialTheme.typography.labelMedium,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                        },
                    )
                    AssistChip(
                        modifier = Modifier.heightIn(min = 44.dp),
                        onClick = onOpenControlEditor,
                        shape = PixelChipShape,
                        border = AssistChipDefaults.assistChipBorder(
                            enabled = true,
                            borderColor = MaterialTheme.colorScheme.outline,
                            borderWidth = PixelBorderWidth,
                        ),
                        label = {
                            Text(
                                text = "Controls: GoyControl",
                                style = MaterialTheme.typography.labelMedium,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                        },
                    )
                }
            }
        }

        // 2. Mandatory Archive & Migration Notice Banner with working Join Discord CTA
        HorizonArchiveMigrationNoticeCard(onJoinDiscord = onJoinDiscord)

        // 3. 2-Column Obsidian Bento Grid (Left: What's New + Discord/GitHub; Right: Mod Loader & Compiler)
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Card(
                modifier = Modifier.weight(0.58f),
                shape = PixelCardShape,
                border = BorderStroke(PixelBorderWidth, MaterialTheme.colorScheme.outline),
                colors = CardDefaults.cardColors(
                    containerColor = MaterialTheme.colorScheme.surfaceVariant,
                ),
            ) {
                Column(
                    modifier = Modifier.fillMaxWidth().padding(16.dp),
                    verticalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        Text(
                            text = "CHANGELOG — MINECRAFT 26.3 • HORIZON ANDROID v1.0.2",
                            style = MaterialTheme.typography.labelLarge,
                            color = MaterialTheme.colorScheme.primary,
                        )
                        Text(
                            text = "• Uncapped Max FPS (260 FPS) with Vulkan non-blocking swapchain & 120Hz+ display",
                            style = MaterialTheme.typography.bodyMedium,
                            color = MaterialTheme.colorScheme.onSurface,
                        )
                        Text(
                            text = "• Native horizon-port-pack compiler (.jar -> .hmod) & Modrinth auto-port",
                            style = MaterialTheme.typography.bodyMedium,
                            color = MaterialTheme.colorScheme.onSurface,
                        )
                        Text(
                            text = "• Crisp Minecraft pixel typography, obsidian & emerald UI & GoyControl snap-grid",
                            style = MaterialTheme.typography.bodyMedium,
                            color = MaterialTheme.colorScheme.onSurface,
                        )
                    }
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        FilledTonalButton(
                            onClick = onJoinDiscord,
                            modifier = Modifier.heightIn(min = 44.dp),
                            shape = PixelButtonShape,
                        ) {
                            Text("Join Discord", style = MaterialTheme.typography.labelLarge)
                        }
                        FilledTonalButton(
                            onClick = onOpenGitHub,
                            modifier = Modifier.heightIn(min = 44.dp),
                            shape = PixelButtonShape,
                        ) {
                            Text("GitHub", style = MaterialTheme.typography.labelLarge)
                        }
                    }
                }
            }

            Card(
                modifier = Modifier.weight(0.42f),
                shape = PixelCardShape,
                border = BorderStroke(PixelBorderWidth, MaterialTheme.colorScheme.outline),
                colors = CardDefaults.cardColors(
                    containerColor = MaterialTheme.colorScheme.surfaceVariant,
                ),
            ) {
                Column(
                    modifier = Modifier.fillMaxWidth().padding(16.dp),
                    verticalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        Text(
                            text = "Mod Loader & Compiler",
                            style = MaterialTheme.typography.titleMedium,
                            color = MaterialTheme.colorScheme.onSurface,
                        )
                        Text(
                            text = "horizon-port-pack • API 415 • .hmod",
                            style = MaterialTheme.typography.bodyMedium,
                            color = MaterialTheme.colorScheme.secondary,
                        )
                        Text(
                            text = "• Active Profile Mods: $activeModsCount enabled",
                            style = MaterialTheme.typography.bodyMedium,
                            color = MaterialTheme.colorScheme.onSurface,
                        )
                        Text(
                            text = "• 60 Built-in Horizon Mods & Shaders Ready",
                            style = MaterialTheme.typography.bodyMedium,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Button(
                            onClick = onOpenCompiler,
                            modifier = Modifier.heightIn(min = 44.dp),
                            shape = PixelButtonShape,
                        ) {
                            Text("Open Compiler", style = MaterialTheme.typography.labelLarge)
                        }
                        FilledTonalButton(
                            onClick = onOpenMods,
                            modifier = Modifier.heightIn(min = 44.dp),
                            shape = PixelButtonShape,
                        ) {
                            Text("Browse Mods", style = MaterialTheme.typography.labelLarge)
                        }
                    }
                }
            }
        }
    }
}

private data class SettingsEntry(
    val category: String,
    val title: String,
    val subtitle: String,
    val actionLabel: String,
    val accent: Boolean,
    val onClick: () -> Unit,
)

private data class CatalogEntry(
    val title: String,
    val subtitle: String,
    val tag: String,
    val installed: Boolean,
    val recommended: Boolean,
)

@Composable
private fun HorizonSettingsOverview(
    playerName: String,
    profileNumber: Int,
    rendererLabel: String,
    fpsLabel: String,
    onCycleRenderer: () -> Unit,
    onCycleFps: () -> Unit,
    onSelectProfile: () -> Unit,
    onOpenControlEditor: () -> Unit,
    onJoinDiscord: () -> Unit,
) {
    var settingsQuery by remember { mutableStateOf("") }
    var selectedCategory by remember { mutableStateOf("All") }
    val categories = listOf("All", "Graphics", "Controls", "Account")

    val entries = listOf(
        SettingsEntry(
            category = "Graphics",
            title = "Rendering Pipeline",
            subtitle = "Active backend: $rendererLabel • Vulkan / OpenGL ES",
            actionLabel = "Cycle Renderer",
            accent = true,
            onClick = onCycleRenderer,
        ),
        SettingsEntry(
            category = "Graphics",
            title = "FPS & Thermal Preset",
            subtitle = "Active target: $fpsLabel • Uncapped swapchain & frame pacing",
            actionLabel = "Cycle FPS",
            accent = false,
            onClick = onCycleFps,
        ),
        SettingsEntry(
            category = "Account",
            title = "Accounts & Ely.by",
            subtitle = "Signed in as $playerName • Profile $profileNumber (Microsoft / Ely.by / Offline)",
            actionLabel = "Switch Profile",
            accent = false,
            onClick = onSelectProfile,
        ),
        SettingsEntry(
            category = "Controls",
            title = "Touch Controls & HUD Studio",
            subtitle = "Edit MCPE / GoyControl layouts, snap-grid, and Event Slots #1–#4",
            actionLabel = "Control Editor",
            accent = true,
            onClick = onOpenControlEditor,
        ),
    )

    val filtered = entries.filter { entry ->
        val catOk = selectedCategory == "All" || entry.category == selectedCategory
        val q = settingsQuery.trim()
        val queryOk = q.isEmpty() ||
            entry.title.contains(q, ignoreCase = true) ||
            entry.subtitle.contains(q, ignoreCase = true) ||
            entry.category.contains(q, ignoreCase = true)
        catOk && queryOk
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState()),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Text(
            text = "Settings & Performance Presets",
            style = MaterialTheme.typography.headlineSmall,
            color = MaterialTheme.colorScheme.onSurface,
        )

        Card(
            modifier = Modifier.fillMaxWidth(),
            shape = PixelCardShape,
            border = BorderStroke(PixelBorderWidth, MaterialTheme.colorScheme.outline),
            colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
        ) {
            Column(
                modifier = Modifier.fillMaxWidth().padding(12.dp),
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                OutlinedTextField(
                    value = settingsQuery,
                    onValueChange = { settingsQuery = it },
                    modifier = Modifier.fillMaxWidth(),
                    singleLine = true,
                    textStyle = MaterialTheme.typography.bodyMedium,
                    placeholder = {
                        Text(
                            text = "Filter settings (renderer, FPS, controls, profile)...",
                            style = MaterialTheme.typography.bodyMedium,
                        )
                    },
                )
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    categories.forEach { cat ->
                        val active = selectedCategory == cat
                        FilterChip(
                            modifier = Modifier.heightIn(min = 44.dp),
                            selected = active,
                            onClick = { selectedCategory = cat },
                            shape = PixelChipShape,
                            border = FilterChipDefaults.filterChipBorder(
                                enabled = true,
                                selected = active,
                                borderColor = MaterialTheme.colorScheme.outline,
                                selectedBorderColor = MaterialTheme.colorScheme.primary,
                                borderWidth = PixelBorderWidth,
                                selectedBorderWidth = PixelBorderWidth,
                            ),
                            label = {
                                Text(text = cat, style = MaterialTheme.typography.labelLarge)
                            },
                        )
                    }
                }
            }
        }

        filtered.forEach { entry ->
            HorizonSettingsRowCard(
                category = entry.category,
                title = entry.title,
                subtitle = entry.subtitle,
                actionLabel = entry.actionLabel,
                accent = entry.accent,
                onClick = entry.onClick,
            )
        }
        HorizonArchiveMigrationNoticeCard(onJoinDiscord = onJoinDiscord)
    }
}

@Composable
private fun HorizonSettingsRowCard(
    category: String,
    title: String,
    subtitle: String,
    actionLabel: String,
    accent: Boolean,
    onClick: () -> Unit,
) {
    Card(
        modifier = Modifier.fillMaxWidth(),
        shape = PixelCardShape,
        border = BorderStroke(
            PixelBorderWidth,
            if (accent) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.outline,
        ),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 16.dp, vertical = 12.dp),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Column(
                modifier = Modifier.weight(1f).padding(end = 12.dp),
                verticalArrangement = Arrangement.spacedBy(3.dp),
            ) {
                Text(
                    text = category.uppercase(),
                    style = MaterialTheme.typography.labelSmall,
                    color = if (accent) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.secondary,
                )
                Text(
                    text = title,
                    style = MaterialTheme.typography.titleMedium,
                    color = MaterialTheme.colorScheme.onSurface,
                )
                Text(
                    text = subtitle,
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            if (accent) {
                Button(
                    onClick = onClick,
                    modifier = Modifier.heightIn(min = 44.dp),
                    shape = PixelButtonShape,
                ) {
                    Text(actionLabel, style = MaterialTheme.typography.labelLarge)
                }
            } else {
                FilledTonalButton(
                    onClick = onClick,
                    modifier = Modifier.heightIn(min = 44.dp),
                    shape = PixelButtonShape,
                ) {
                    Text(actionLabel, style = MaterialTheme.typography.labelLarge)
                }
            }
        }
    }
}

@Composable
private fun HorizonCatalogPanel(
    destination: HorizonDestination,
    activeModsCount: Int,
    onOpenCompiler: () -> Unit,
    onOpenSettings: () -> Unit,
) {
    var searchQuery by remember(destination) { mutableStateOf("") }
    var selectedFilter by remember(destination) { mutableStateOf("All") }
    val filters = listOf("All", "Installed", "Recommended", "26.3 Ready")

    val catalogItems = remember(destination) {
        when (destination) {
            HorizonDestination.Mods -> listOf(
                CatalogEntry("Sodium-Horizon Vulkan", "Chunk mesh & Vulkan instancing boost", "26.3 Ready", true, true),
                CatalogEntry("Zoom & Spyglass Plus", "Smooth optical zoom with touch-gesture support", "Installed", true, true),
                CatalogEntry("Minimap & Waypoints", "Obsidian HUD minimap with death markers", "Installed", true, false),
                CatalogEntry("SmartF3 Overlay", "Compact mobile FPS, biome & chunk telemetry", "26.3 Ready", false, true),
            )
            HorizonDestination.Packs -> listOf(
                CatalogEntry("Faithful 32x Mobile", "Crisp 32x textures tuned for high-DPI phones", "26.3 Ready", true, true),
                CatalogEntry("Vanilla Tweaks Dark UI", "Obsidian inventory & hotbar refresh", "Installed", true, false),
                CatalogEntry("Monocraft Pixel HUD", "Authentic Minecraft bitmap typography pack", "26.3 Ready", true, true),
            )
            HorizonDestination.Shaders -> listOf(
                CatalogEntry("Horizon PBR Lite", "Mobile Vulkan water reflections & soft clouds", "26.3 Ready", true, true),
                CatalogEntry("Complementary Mobile", "Balanced lighting & atmospheric fog", "Recommended", false, true),
                CatalogEntry("Fast Vanilla+ Shadows", "120Hz-friendly dynamic sun shadows", "Installed", true, false),
            )
            HorizonDestination.Skins -> listOf(
                CatalogEntry("Active Player Skin", "Synced from Microsoft / Ely.by / Offline wardrobe", "Installed", true, true),
                CatalogEntry("Slim (Alex) 3px Arms", "Switch model arm geometry with live preview", "26.3 Ready", true, false),
                CatalogEntry("Cape & Elytra Layer", "Toggle HD capes & custom Elytra textures", "Recommended", false, true),
            )
            else -> listOf(
                CatalogEntry("Active Profile Bundle", "$activeModsCount enabled mods & packs ready to launch", "Installed", true, true),
                CatalogEntry("horizon-port-pack Cache", "Compiled .hmod artifacts for Minecraft 26.3", "26.3 Ready", true, true),
                CatalogEntry("Bundled Android Mods", "Zoom, Minimap, Recipes & SmartF3 statically linked", "Installed", true, false),
            )
        }
    }

    val visibleItems = catalogItems.filter { item ->
        val filterOk = when (selectedFilter) {
            "Installed" -> item.installed
            "Recommended" -> item.recommended
            "26.3 Ready" -> item.tag == "26.3 Ready"
            else -> true
        }
        val q = searchQuery.trim()
        val queryOk = q.isEmpty() ||
            item.title.contains(q, ignoreCase = true) ||
            item.subtitle.contains(q, ignoreCase = true) ||
            item.tag.contains(q, ignoreCase = true)
        filterOk && queryOk
    }

    Surface(
        modifier = Modifier
            .fillMaxSize()
            .border(PixelBorderWidth, MaterialTheme.colorScheme.outline, PixelCardShape),
        shape = PixelCardShape,
        color = MaterialTheme.colorScheme.surface,
    ) {
        Column(
            modifier = Modifier
                .fillMaxSize()
                .verticalScroll(rememberScrollState())
                .padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Column(modifier = Modifier.weight(1f).padding(end = 12.dp)) {
                    Text(
                        text = "${destination.label} — Horizon Android v1.0.2",
                        style = MaterialTheme.typography.headlineSmall,
                        color = MaterialTheme.colorScheme.onSurface,
                    )
                    Text(
                        text = "Active profile mods: $activeModsCount enabled • Monocraft Obsidian UI",
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Button(
                        onClick = onOpenCompiler,
                        modifier = Modifier.heightIn(min = 44.dp),
                        shape = PixelButtonShape,
                    ) {
                        Text("Open Compiler", style = MaterialTheme.typography.labelLarge)
                    }
                    FilledTonalButton(
                        onClick = onOpenSettings,
                        modifier = Modifier.heightIn(min = 44.dp),
                        shape = PixelButtonShape,
                    ) {
                        Text("Settings", style = MaterialTheme.typography.labelLarge)
                    }
                }
            }

            OutlinedTextField(
                value = searchQuery,
                onValueChange = { searchQuery = it },
                modifier = Modifier.fillMaxWidth(),
                singleLine = true,
                textStyle = MaterialTheme.typography.bodyMedium,
                placeholder = {
                    Text(
                        text = "Search ${destination.label.lowercase()}...",
                        style = MaterialTheme.typography.bodyMedium,
                    )
                },
            )

            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                filters.forEach { chip ->
                    val active = selectedFilter == chip
                    FilterChip(
                        modifier = Modifier.heightIn(min = 44.dp),
                        selected = active,
                        onClick = { selectedFilter = chip },
                        shape = PixelChipShape,
                        border = FilterChipDefaults.filterChipBorder(
                            enabled = true,
                            selected = active,
                            borderColor = MaterialTheme.colorScheme.outline,
                            selectedBorderColor = MaterialTheme.colorScheme.primary,
                            borderWidth = PixelBorderWidth,
                            selectedBorderWidth = PixelBorderWidth,
                        ),
                        label = {
                            Text(text = chip, style = MaterialTheme.typography.labelLarge)
                        },
                    )
                }
            }

            visibleItems.forEach { item ->
                Card(
                    modifier = Modifier.fillMaxWidth(),
                    shape = PixelCardShape,
                    border = BorderStroke(
                        PixelBorderWidth,
                        if (item.installed) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.outline,
                    ),
                    colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceVariant),
                ) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 14.dp, vertical = 12.dp),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Column(
                            modifier = Modifier.weight(1f).padding(end = 12.dp),
                            verticalArrangement = Arrangement.spacedBy(3.dp),
                        ) {
                            Text(
                                text = item.title,
                                style = MaterialTheme.typography.titleMedium,
                                color = MaterialTheme.colorScheme.onSurface,
                            )
                            Text(
                                text = item.subtitle,
                                style = MaterialTheme.typography.bodyMedium,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                maxLines = 2,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                        AssistChip(
                            modifier = Modifier.heightIn(min = 44.dp),
                            onClick = onOpenCompiler,
                            shape = PixelChipShape,
                            border = AssistChipDefaults.assistChipBorder(
                                enabled = true,
                                borderColor = if (item.installed) MaterialTheme.colorScheme.primary
                                else MaterialTheme.colorScheme.secondary,
                                borderWidth = PixelBorderWidth,
                            ),
                            label = {
                                Text(
                                    text = if (item.installed) "Enabled" else item.tag,
                                    style = MaterialTheme.typography.labelLarge,
                                    color = if (item.installed) MaterialTheme.colorScheme.primary
                                    else MaterialTheme.colorScheme.secondary,
                                )
                            },
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun HorizonCompilerWorkbench(
    mode: HorizonCompilerMode,
    onModeChange: (HorizonCompilerMode) -> Unit,
    query: String,
    onQueryChange: (String) -> Unit,
    onExecute: () -> Unit,
) {
    Column(
        modifier = Modifier.fillMaxSize(),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(
                text = "horizon-port-pack & Native Compiler",
                style = MaterialTheme.typography.titleLarge,
                color = MaterialTheme.colorScheme.onSurface,
            )
            SingleChoiceSegmentedButtonRow {
                HorizonCompilerMode.entries.forEachIndexed { idx, item ->
                    SegmentedButton(
                        modifier = Modifier.heightIn(min = 44.dp),
                        selected = mode == item,
                        onClick = { onModeChange(item) },
                        shape = SegmentedButtonDefaults.itemShape(
                            index = idx,
                            count = HorizonCompilerMode.entries.size,
                        ),
                    ) {
                        Text(item.label, style = MaterialTheme.typography.labelMedium)
                    }
                }
            }
        }

        Card(
            modifier = Modifier.fillMaxWidth(),
            shape = PixelCardShape,
            border = BorderStroke(PixelBorderWidth, MaterialTheme.colorScheme.outline),
            colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
        ) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(14.dp),
                horizontalArrangement = Arrangement.spacedBy(10.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                OutlinedTextField(
                    value = query,
                    onValueChange = onQueryChange,
                    modifier = Modifier.weight(1f),
                    singleLine = true,
                    textStyle = MaterialTheme.typography.bodyMedium,
                    placeholder = {
                        Text(
                            text = "Enter Modrinth slug/URL or local .jar / .mrpack path...",
                            style = MaterialTheme.typography.bodyMedium,
                        )
                    },
                )
                Button(
                    onClick = onExecute,
                    modifier = Modifier.heightIn(min = 44.dp),
                    shape = PixelButtonShape,
                ) {
                    Text(
                        text = if (mode == HorizonCompilerMode.NativeSoBuild) "Build Native .so"
                        else "Port & Compile",
                        style = MaterialTheme.typography.labelLarge,
                    )
                }
            }
        }
    }
}
