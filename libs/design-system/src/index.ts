// z.i.b.b.y design system — public surface.
// Apps import only from here; raw Tailwind classes never leave this library.

// ---------------------------------------------------------------------------
// Utilities
// ---------------------------------------------------------------------------
export { cn } from "./utils/cn";
export { mergeRefs } from "./utils/refs";

// ---------------------------------------------------------------------------
// Token system
// ---------------------------------------------------------------------------
export {
  BRIDGE_DENSITY,
  DENSITIES,
  DENSITY_SCALE,
  LAYOUT,
  mergeTheme,
  resolvePadding,
  spacingToPx,
  spacingToVar,
  spacingValues,
  tokensToCssVars,
} from "./tokens";
export type { Density, Padding, PartialTheme, Size, Spacing, Theme } from "./tokens";

// ---------------------------------------------------------------------------
// Canonical state vocabulary (the living-state contract — see theme/LIVING-STATE.md)
// ---------------------------------------------------------------------------
export {
  LEGACY_TONE_MAP,
  normalizeStateTone,
  normalizeToneLike,
  resetStateToneHexCache,
  resolveStateToneHex,
  STATE_LABEL,
  STATE_ORDER,
  STATE_TONES,
  stateToneHex,
  stateToneVar,
} from "./stateTone";
export type { AnyStateTone, LegacyStateTone, StateTone } from "./stateTone";

// ---------------------------------------------------------------------------
// Theme registry
// ---------------------------------------------------------------------------
export {
  defaultDarkTokens,
  defaultLightTokens,
  tokensForTheme,
} from "./DesignSystemContext/themeRegistry";

// ---------------------------------------------------------------------------
// DesignSystemProvider + hooks
// ---------------------------------------------------------------------------
export {
  DENSITY_STORAGE_KEY,
  DesignSystemProvider,
  THEME_STORAGE_KEY,
} from "./DesignSystemContext/DesignSystemProvider";
export type {
  DesignSystemProviderProps,
  ResolvedTheme,
  ThemeChoice,
} from "./DesignSystemContext/DesignSystemProvider";
export { ThemeScript, ThemeScriptTestId } from "./DesignSystemContext/ThemeScript";
export type { ThemeScriptProps } from "./DesignSystemContext/ThemeScript";
export { useResolvedTheme, useSpacing, useTokens } from "./DesignSystemContext/hooks";
export { useOverlayStack } from "./hooks/useOverlayStack";
export type { OverlayStackHandle } from "./hooks/useOverlayStack";

// ---------------------------------------------------------------------------
// Primitives
// ---------------------------------------------------------------------------
export {
  computeContainerStyle,
  Container,
  ContainerTestId,
  CONTAINER_STYLE_KEYS,
} from "./components/Container";
export type { ContainerAs, ContainerProps } from "./components/Container";
export { Grid, GridTestId } from "./components/Grid/Grid";
export type { GridAlign, GridCols, GridProps } from "./components/Grid/Grid";
export { Pressable, PressableTestId } from "./components/Pressable/Pressable";
export type { PressableProps, PressableChipTone } from "./components/Pressable/Pressable";
export { Spacer, SpacerTestId } from "./components/Spacer";
export type { SpacerProps } from "./components/Spacer";
export { Row, Stack, StackTestId } from "./components/Stack";
export type { RowProps, StackProps } from "./components/Stack";
export { Surface, SurfaceTestId } from "./components/Surface/Surface";
export type { SurfaceProps } from "./components/Surface/Surface";

// ---------------------------------------------------------------------------
// Foundations
// ---------------------------------------------------------------------------
export { Icon, IconTestId, iconNames } from "./components/Icon/Icon";
export type { IconName, IconProps, IconStroke, IconTone } from "./components/Icon/Icon";

export { IconBadge, IconBadgeTestId } from "./components/IconBadge/IconBadge";
export type { IconBadgeProps } from "./components/IconBadge/IconBadge";
export { EngineBadge, EngineBadgeTestId, EngineGlyph } from "./components/EngineBadge/EngineBadge";
export type { EngineBadgeEngine, EngineBadgeProps } from "./components/EngineBadge/EngineBadge";

export { IconTile, IconTileTestId } from "./components/IconTile/IconTile";
export type {
  IconTileProps,
  IconTileRadius,
  IconTileShape,
  IconTileSize,
  IconTileTone,
} from "./components/IconTile/IconTile";

export { EntityCard, EntityCardTestId } from "./components/EntityCard/EntityCard";
export type { EntityCardProps } from "./components/EntityCard/EntityCard";

// ---------------------------------------------------------------------------
// Generic components
// ---------------------------------------------------------------------------
export { Typography, TypographyTestId } from "./components/Typography/Typography";
export type {
  TypographyAlign,
  TypographyLeading,
  TypographyProps,
  TypographySize,
  TypographyTone,
  TypographyTracking,
  TypographyType,
  TypographyVariant,
  TypographyWeight,
} from "./components/Typography/Typography";

export { Divider, DividerTestId } from "./components/Divider/Divider";
export type { DividerProps } from "./components/Divider/Divider";

export { Chip, ChipTestId } from "./components/Chip/Chip";
export type { ChipProps, ChipTone } from "./components/Chip/Chip";

export { Checkbox, CheckboxTestId } from "./components/Checkbox/Checkbox";
export type { CheckboxProps, CheckboxSize } from "./components/Checkbox/Checkbox";

export { Tag, TagTestId, riskIcon } from "./components/Tag/Tag";
export type { RiskKind, TagProps, TagTone } from "./components/Tag/Tag";

export { Kbd, KbdTestId } from "./components/Kbd/Kbd";
export type { KbdProps } from "./components/Kbd/Kbd";
export { Stepper, StepperTestId } from "./components/Stepper/Stepper";
export type { StepperProps } from "./components/Stepper/Stepper";
export {
  InspectorSection,
  InspectorSectionTestId,
} from "./components/InspectorSection/InspectorSection";
export type { InspectorSectionProps } from "./components/InspectorSection/InspectorSection";

export { SearchBar, SearchBarTestId } from "./components/SearchBar/SearchBar";
export type { SearchBarProps } from "./components/SearchBar/SearchBar";

export { SearchInput, SearchInputTestId } from "./components/SearchInput/SearchInput";
export type { SearchInputProps } from "./components/SearchInput/SearchInput";

export { SearchMenu, SearchMenuTestId } from "./components/SearchMenu/SearchMenu";
export type {
  SearchMenuItem,
  SearchMenuProps,
  SearchMenuSection,
} from "./components/SearchMenu/SearchMenu";

export { Alert, AlertTestId } from "./components/Alert/Alert";
export type { AlertProps, AlertSeverity } from "./components/Alert/Alert";

export {
  Card,
  CardActions,
  CardContent,
  CardFooter,
  CardHeader,
  CardTestId,
} from "./components/Card/Card";
export type { CardProps } from "./components/Card/Card";

export { LivingGlow, LivingGlowTestId } from "./components/LivingGlow/LivingGlow";
export type { LivingGlowIntensity, LivingGlowProps } from "./components/LivingGlow/LivingGlow";

export { FloatingPanel, FloatingPanelTestId } from "./components/FloatingPanel/FloatingPanel";
export type { FloatingPanelProps } from "./components/FloatingPanel/FloatingPanel";

export { Dialog, DialogBody, DialogTestId } from "./components/Dialog/Dialog";
export type { DialogProps, DialogWidth } from "./components/Dialog/Dialog";

export { Tab, TabList, TabPanel, Tabs, TabsTestId } from "./components/Tabs/Tabs";
export type { TabProps, TabsProps } from "./components/Tabs/Tabs";

export {
  Accordion,
  AccordionDetails,
  AccordionItem,
  AccordionSummary,
  AccordionTestId,
} from "./components/Accordion/Accordion";
export type {
  AccordionDetailsProps,
  AccordionItemProps,
  AccordionProps,
  AccordionSummaryProps,
} from "./components/Accordion/Accordion";

export { Button, ButtonTestId } from "./components/Button/Button";
export type { ButtonIntent, ButtonProps, ButtonSize } from "./components/Button/Button";

export { HoldButton, HoldButtonTestId } from "./components/HoldButton/HoldButton";
export type { HoldButtonProps, HoldButtonSize } from "./components/HoldButton/HoldButton";

export { getUsageTone, Progress, ProgressTestId } from "./components/Progress/Progress";
export type { ProgressBarTone, ProgressProps, ProgressTone } from "./components/Progress/Progress";

export { ProgressRing, ProgressRingTestId } from "./components/ProgressRing/ProgressRing";
export type { ProgressRingProps, ProgressRingSize } from "./components/ProgressRing/ProgressRing";

export { AgentBadge, AgentBadgeTestId } from "./components/AgentBadge/AgentBadge";
export type { AgentBadgeProps } from "./components/AgentBadge/AgentBadge";
export { Avatar, AvatarTestId } from "./components/Avatar/Avatar";
export type { AvatarProps, AvatarSize } from "./components/Avatar/Avatar";
export { StatusDot, StatusDotTestId } from "./components/StatusDot/StatusDot";
export type { DotTone, StatusDotProps } from "./components/StatusDot/StatusDot";

export { TypingDots, TypingDotsTestId } from "./components/TypingDots/TypingDots";
export type { TypingDotsProps } from "./components/TypingDots/TypingDots";

export { StatePill, StatePillTestId } from "./components/StatePill/StatePill";
export type { StatePillProps } from "./components/StatePill/StatePill";

export { CellStrip, CellStripTestId } from "./components/CellStrip/CellStrip";
export type { CellStripProps } from "./components/CellStrip/CellStrip";

export { Toggle, ToggleTestId } from "./components/Toggle/Toggle";
export type { ToggleProps, ToggleSize } from "./components/Toggle/Toggle";
export { Tooltip, TooltipTestId } from "./components/Tooltip/Tooltip";
export type { TooltipProps, TooltipSide } from "./components/Tooltip/Tooltip";

export { Panel, PanelTestId } from "./components/Panel/Panel";
export type { PanelProps } from "./components/Panel/Panel";

export { CodeBlock, CodeBlockTestId } from "./components/CodeBlock/CodeBlock";
export type { CodeBlockHeight, CodeBlockProps } from "./components/CodeBlock/CodeBlock";

export { Corners } from "./components/Card/Card";
export type { CornersProps, CornersTone } from "./components/Card/Card";

export { Stat, StatTestId } from "./components/Stat/Stat";
export type { StatProps, StatTone } from "./components/Stat/Stat";

export { Sparkline, SparklineTestId } from "./components/Sparkline/Sparkline";
export type { SparklineProps } from "./components/Sparkline/Sparkline";

export { Field, FieldTestId } from "./components/form/Field";
export type { FieldControl, FieldLayout, FieldProps, SelectOption } from "./components/form/Field";

export {
  TextInputField,
  TextInputFieldTestId,
} from "./components/form/TextInputField/TextInputField";
export type { TextInputFieldProps } from "./components/form/TextInputField/TextInputField";

export { NumberField, NumberFieldTestId } from "./components/form/NumberField/NumberField";
export type { NumberFieldProps } from "./components/form/NumberField/NumberField";

export { TextAreaField, TextAreaFieldTestId } from "./components/form/TextAreaField/TextAreaField";
export type { TextAreaFieldProps } from "./components/form/TextAreaField/TextAreaField";

export {
  HighlightTextAreaField,
  HighlightTextAreaFieldTestId,
} from "./components/form/HighlightTextAreaField/HighlightTextAreaField";
export type {
  HighlightRange,
  HighlightTextAreaFieldProps,
  HighlightTone,
} from "./components/form/HighlightTextAreaField/HighlightTextAreaField";
export { HighlightText, HighlightTextTestId } from "./components/HighlightText/HighlightText";
export type { HighlightTextProps } from "./components/HighlightText/HighlightText";

export { SelectField } from "./components/form/SelectField/SelectField";
export type {
  SelectFieldMultiProps,
  SelectFieldProps,
  SelectFieldSingleProps,
} from "./components/form/SelectField/SelectField";

export { SegmentPickerField } from "./components/form/SegmentPickerField/SegmentPickerField";
export type { SegmentPickerFieldProps } from "./components/form/SegmentPickerField/SegmentPickerField";

export {
  SchedulePicker,
  SchedulePickerTestId,
} from "./components/form/SchedulePicker/SchedulePicker";
export type {
  Schedule,
  ScheduleRepeat,
  SchedulePickerLabels,
  SchedulePickerProps,
} from "./components/form/SchedulePicker/SchedulePicker";

export { ScheduleField } from "./components/form/ScheduleField/ScheduleField";
export type { ScheduleFieldProps } from "./components/form/ScheduleField/ScheduleField";

export { ToggleField, ToggleFieldTestId } from "./components/form/ToggleField/ToggleField";
export type { ToggleFieldProps } from "./components/form/ToggleField/ToggleField";

export {
  FilePickerField,
  FilePickerFieldTestId,
} from "./components/form/FilePickerField/FilePickerField";
export type { FilePickerFieldProps } from "./components/form/FilePickerField/FilePickerField";

export { DropZone, DropZoneTestId } from "./components/DropZone/DropZone";
export type { DropZoneProps, FileAccept, FileRejection } from "./components/DropZone/DropZone";

export { FilePreview, FilePreviewTestId, iconForFile } from "./components/FilePreview/FilePreview";
export type { FilePreviewProps } from "./components/FilePreview/FilePreview";

export { DropZoneField } from "./components/form/DropZoneField/DropZoneField";
export type { DropZoneFieldProps } from "./components/form/DropZoneField/DropZoneField";

export { MarkdownEditor, MarkdownEditorTestId } from "./components/MarkdownEditor/MarkdownEditor";
export { SourceEditor, SourceEditorTestId } from "./components/SourceEditor/SourceEditor";
export type { SourceEditorProps } from "./components/SourceEditor/SourceEditor";
export type {
  MarkdownEditorProps,
  WikilinkTarget,
} from "./components/MarkdownEditor/MarkdownEditor";
export { Markdown, MarkdownTestId } from "./components/Markdown/Markdown";
export type { MarkdownProps, MarkdownVariant } from "./components/Markdown/Markdown";

export { GraphInlineInput, GraphInlineInputTestId } from "./components/Graph/GraphInlineInput";
export type {
  GraphInlineInputProps,
  GraphInlineInputVariant,
} from "./components/Graph/GraphInlineInput";
export { GraphIconButton, GraphIconButtonTestId } from "./components/Graph/GraphIconButton";
export type {
  GraphIconButtonProps,
  GraphIconButtonVariant,
} from "./components/Graph/GraphIconButton";

export { htmlFontAttrs } from "./utils/domAttrs";

// ---------------------------------------------------------------------------
// Dashboard chrome (router-agnostic, domain-neutral — stays in DS)
// ---------------------------------------------------------------------------
export { ButtonGroup, ButtonGroupTestId } from "./components/ButtonGroup/ButtonGroup";
export type {
  ButtonGroupOption,
  ButtonGroupProps,
  ButtonGroupTone,
} from "./components/ButtonGroup/ButtonGroup";

export { Dropdown, DropdownTestId } from "./components/Dropdown/Dropdown";
export type {
  DropdownMultiProps,
  DropdownOption,
  DropdownProps,
  DropdownSingleProps,
  DropdownSize,
  DropdownTone,
  DropdownVariant,
} from "./components/Dropdown/Dropdown";

export { MenuSurface, MenuSurfaceTestId } from "./components/MenuSurface/MenuSurface";
export type { MenuSurfaceAlign, MenuSurfaceProps } from "./components/MenuSurface/MenuSurface";

export { IndentRail, IndentRailTestId } from "./components/IndentRail/IndentRail";
export type { IndentRailProps } from "./components/IndentRail/IndentRail";

export { DropDownButton, DropDownButtonTestId } from "./components/DropDownButton/DropDownButton";
export type {
  DropDownButtonItem,
  DropDownButtonProps,
} from "./components/DropDownButton/DropDownButton";

export { MenuButton, MenuButtonTestId } from "./components/MenuButton/MenuButton";
export type {
  MenuButtonDivider,
  MenuButtonEntry,
  MenuButtonHeading,
  MenuButtonItem,
  MenuButtonProps,
  MenuButtonTriggerProps,
} from "./components/MenuButton/MenuButton";

export {
  List,
  ListItem,
  ListItemBadge,
  ListItemIcon,
  ListItemText,
  ListTestId,
} from "./components/List/List";
export type {
  ListItemBadgeProps,
  ListItemIconProps,
  ListItemProps,
  ListProps,
  NavItem,
} from "./components/List/List";

// ---------------------------------------------------------------------------
// Overlay and navigation (ZA-05)
// ---------------------------------------------------------------------------
export { MobileMenu, MobileMenuTestId } from "./components/MobileMenu/MobileMenu";
export type {
  MobileMenuItem,
  MobileMenuProps,
  MobileMenuSection,
} from "./components/MobileMenu/MobileMenu";
export { MobileToolbar, MobileToolbarTestId } from "./components/MobileToolbar/MobileToolbar";
export type { MobileToolbarProps } from "./components/MobileToolbar/MobileToolbar";
export { Sheet, SheetTestId } from "./components/Sheet/Sheet";
export type { SheetProps, SheetSide, SheetWidth } from "./components/Sheet/Sheet";

export { CommandPalette, CommandPaletteTestId } from "./components/CommandPalette/CommandPalette";
export type {
  CommandPaletteGroup,
  CommandPaletteItem,
  CommandPaletteProps,
} from "./components/CommandPalette/CommandPalette";

export { ApprovalCard, ApprovalCardTestId } from "./components/ApprovalCard/ApprovalCard";
export type {
  ApprovalCardDensity,
  ApprovalCardProps,
} from "./components/ApprovalCard/ApprovalCard";

export { SubNav, SubNavTestId } from "./components/SubNav/SubNav";
export type { SubNavItem, SubNavLinkComponent, SubNavProps } from "./components/SubNav/SubNav";

export { PatternCard, PatternCardTestId } from "./components/PatternCard/PatternCard";
export type { PatternCardProps } from "./components/PatternCard/PatternCard";

export { ContactRow, ContactRowTestId } from "./components/ContactRow/ContactRow";
export type { ContactRowProps } from "./components/ContactRow/ContactRow";

export { Breadcrumb, BreadcrumbTestId } from "./components/Breadcrumb/Breadcrumb";
export type { BreadcrumbItem, BreadcrumbProps } from "./components/Breadcrumb/Breadcrumb";

export { TextLink, TextLinkTestId } from "./components/TextLink/TextLink";
export type { TextLinkProps } from "./components/TextLink/TextLink";

// ---------------------------------------------------------------------------
// Data & layout (ZA-04)
// ---------------------------------------------------------------------------
export { SectionLabel, SectionLabelTestId } from "./components/SectionLabel/SectionLabel";
export type { SectionLabelProps } from "./components/SectionLabel/SectionLabel";

export {
  SegmentedControl,
  SegmentedControlTestId,
} from "./components/SegmentedControl/SegmentedControl";
export type {
  SegmentedControlItem,
  SegmentedControlProps,
  SegmentedControlSize,
} from "./components/SegmentedControl/SegmentedControl";

export { MetricStrip, MetricStripTestId } from "./components/MetricStrip/MetricStrip";
export type {
  MetricStripColumns,
  MetricStripItem,
  MetricStripProps,
} from "./components/MetricStrip/MetricStrip";

export { RailSplit, RailSplitTestId } from "./components/RailSplit/RailSplit";
export type { RailSplitProps } from "./components/RailSplit/RailSplit";

export { RailItem, RailItemTestId } from "./components/RailItem/RailItem";
export type { RailItemProps, RailItemTense } from "./components/RailItem/RailItem";

export { ToggleChip, ToggleChipTestId } from "./components/ToggleChip/ToggleChip";
export type { ToggleChipProps } from "./components/ToggleChip/ToggleChip";

export { DiffstatList, DiffstatListTestId } from "./components/DiffstatList/DiffstatList";
export type { DiffstatListFile, DiffstatListProps } from "./components/DiffstatList/DiffstatList";

export { FileTreeList, FileTreeListTestId } from "./components/FileTreeList/FileTreeList";
export type { FileTreeListEntry, FileTreeListProps } from "./components/FileTreeList/FileTreeList";
export { FolderView, FolderViewTestId } from "./components/FolderView/FolderView";
export type {
  FolderViewEntry,
  FolderViewMenuItem,
  FolderViewMode,
  FolderViewProps,
} from "./components/FolderView/FolderView";

export { DataTable, DataTableTestId } from "./components/DataTable/DataTable";
export type {
  ColumnWidth,
  DataTableColumn,
  DataTableSort,
  DataTableProps,
} from "./components/DataTable/DataTable";

export { FilterBar, FilterBarTestId } from "./components/FilterBar/FilterBar";
export type { FilterBarProps } from "./components/FilterBar/FilterBar";

export { LogStream, LogStreamTestId } from "./components/LogStream/LogStream";
export type { LogStreamLine, LogStreamProps } from "./components/LogStream/LogStream";

export {
  ChainRouteStrip,
  ChainRouteStripTestId,
} from "./components/ChainRouteStrip/ChainRouteStrip";
export type {
  ChainRouteStripGate,
  ChainRouteStripProps,
  GateMode,
  ChainRouteStripSize,
  ChainRouteStripStep,
} from "./components/ChainRouteStrip/ChainRouteStrip";

export {
  WorkflowStepStrip,
  WorkflowStepStripTestId,
} from "./components/WorkflowStepStrip/WorkflowStepStrip";
export type {
  WorkflowStepStripPhase,
  WorkflowStepStripProps,
} from "./components/WorkflowStepStrip/WorkflowStepStrip";

export { OptionToggle, OptionToggleTestId } from "./components/OptionToggle/OptionToggle";
export type { OptionToggleOption, OptionToggleProps } from "./components/OptionToggle/OptionToggle";

export { BudgetMeter, BudgetMeterTestId } from "./components/BudgetMeter/BudgetMeter";
export type { BudgetMeterProps } from "./components/BudgetMeter/BudgetMeter";

export { LimitBar, LimitBarTestId } from "./components/LimitBar/LimitBar";
export type { LimitBarProps } from "./components/LimitBar/LimitBar";
export { UsagePanel, UsagePanelTestId } from "./components/UsagePanel/UsagePanel";
export type { UsagePanelItem, UsagePanelProps } from "./components/UsagePanel/UsagePanel";

export { Slider, SliderTestId } from "./components/Slider/Slider";
export type { SliderProps } from "./components/Slider/Slider";
export { StepSlider, StepSliderTestId } from "./components/StepSlider/StepSlider";
export type { StepSliderProps, StepSliderStep } from "./components/StepSlider/StepSlider";

export { DiffView, DiffViewTestId } from "./components/DiffView/DiffView";
export type {
  DiffHunk,
  DiffLine,
  DiffLineType,
  DiffViewProps,
  DiffViewStat,
} from "./components/DiffView/DiffView";

export {
  CONFIRM_DELETE_TIMEOUT_MS,
  ConfirmDeleteButton,
  ConfirmDeleteButtonTestId,
} from "./components/ConfirmDeleteButton/ConfirmDeleteButton";
export type { ConfirmDeleteButtonProps } from "./components/ConfirmDeleteButton/ConfirmDeleteButton";

export { Legend, LegendTestId } from "./components/Legend/Legend";
export type { LegendItem, LegendProps } from "./components/Legend/Legend";

export { EmptyState, EmptyStateTestId } from "./components/EmptyState/EmptyState";
export type { EmptyStateProps } from "./components/EmptyState/EmptyState";

// ---------------------------------------------------------------------------
// Shell components + Splash (ZA-06)
// ---------------------------------------------------------------------------
export {
  AppFrame,
  AppFrameTestId,
  APP_FRAME_MAIN_CONTENT_ID,
} from "./components/AppFrame/AppFrame";
export type { AppFrameProps } from "./components/AppFrame/AppFrame";

export { AppHeader, AppHeaderTestId } from "./components/AppHeader/AppHeader";
export type { AppHeaderProps } from "./components/AppHeader/AppHeader";

export { ActivityDock, ActivityDockTestId } from "./components/ActivityDock/ActivityDock";
export type { ActivityDockItem, ActivityDockProps } from "./components/ActivityDock/ActivityDock";

export { Rail, RailTestId } from "./components/Rail/Rail";
export type { RailProps } from "./components/Rail/Rail";

export { ChatDock, ChatDockTestId } from "./components/ChatDock/ChatDock";
export type { ChatDockProps } from "./components/ChatDock/ChatDock";
export { ChatBubble, ChatBubbleTestId } from "./components/ChatBubble/ChatBubble";
export type { ChatBubbleProps } from "./components/ChatBubble/ChatBubble";
export { InputFrame, InputFrameTestId } from "./components/InputFrame/InputFrame";
export type { InputFrameProps } from "./components/InputFrame/InputFrame";
export { VoiceBars, VoiceBarsTestId } from "./components/VoiceBars/VoiceBars";

export {
  Splash,
  SplashTestId,
  SPLASH_EXIT_MS,
  SPLASH_INTRO_MS,
  SPLASH_STEP_MS,
} from "./components/Splash/Splash";
export type { SplashPhase, SplashProps } from "./components/Splash/Splash";

export { BrandMark, BrandMarkTestId } from "./components/BrandMark/BrandMark";
export type {
  BrandMarkProps,
  BrandMarkSize,
  BrandMarkState,
} from "./components/BrandMark/BrandMark";
export { ZibbyOrb, ZibbyOrbTestId, ZIBBY_ORB_STATES } from "./components/ZibbyOrb/ZibbyOrb";
export type { ZibbyOrbProps, ZibbyOrbState } from "./components/ZibbyOrb/ZibbyOrb";
export {
  ZibbyOverlay,
  ZibbyOverlayTestId,
  ZIBBY_OVERLAY_AUTOFOCUS_ATTR,
  SIDE_RATIO_DEFAULT as ZIBBY_OVERLAY_SIDE_RATIO_DEFAULT,
} from "./components/ZibbyOverlay/ZibbyOverlay";
export type {
  ZibbyOverlayProps,
  ZibbyOverlayPhase,
  ZibbyOverlaySideMode,
} from "./components/ZibbyOverlay/ZibbyOverlay";
export {
  CanvasPanel,
  CanvasPanelTestId,
  type CanvasPanelBanner,
  type CanvasPanelPreviewWidth,
  type CanvasPanelProps,
  type CanvasPanelStatus,
  type CanvasPanelVersion,
} from "./components/CanvasPanel/CanvasPanel";
export {
  CanvasCard,
  CanvasCardTestId,
  type CanvasCardProps,
  type CanvasCardSize,
} from "./components/CanvasCard/CanvasCard";
export { Wordmark, WordmarkTestId } from "./components/Wordmark/Wordmark";
export type { WordmarkProps, WordmarkSize } from "./components/Wordmark/Wordmark";

export { SkipLink, SkipLinkTestId } from "./components/SkipLink/SkipLink";
export type { SkipLinkProps } from "./components/SkipLink/SkipLink";
export { FileDiffView, FileDiffViewTestId } from "./components/FileDiffView/FileDiffView";
export type { FileDiffViewProps } from "./components/FileDiffView/FileDiffView";

// --- Widget board kit (Bridge dashboard; generic) ---
export { WidgetBoard, WidgetBoardTestId } from "./components/WidgetBoard/WidgetBoard";
export type { WidgetBoardProps } from "./components/WidgetBoard/WidgetBoard";
export {
  WidgetPlaceholder,
  WidgetPlaceholderTestId,
  type WidgetPlaceholderProps,
} from "./components/WidgetPlaceholder/WidgetPlaceholder";
export {
  WidgetSkeleton,
  WidgetSkeletonTestId,
  type WidgetSkeletonKind,
  type WidgetSkeletonProps,
} from "./components/WidgetSkeleton/WidgetSkeleton";
export { WidgetFrame, WidgetFrameTestId } from "./components/WidgetFrame/WidgetFrame";
export type {
  ResizeCorner,
  WidgetFrameProps,
  WidgetSpecies,
  WidgetTier,
} from "./components/WidgetFrame/WidgetFrame";
export {
  CommandBar,
  CommandBarButton,
  CommandBarGroup,
  CommandBarTestId,
  CommandBarText,
} from "./components/CommandBar/CommandBar";
export type {
  CommandBarButtonProps,
  CommandBarProps,
  CommandBarTextProps,
} from "./components/CommandBar/CommandBar";
export { DensityMenu, DensityMenuTestId } from "./components/DensityMenu/DensityMenu";
export type { DensityMenuProps } from "./components/DensityMenu/DensityMenu";
export {
  BoardColumnHeader,
  BoardGrid,
  BoardLead,
  BoardLine,
  BoardRow,
  BoardRowTestId,
} from "./components/BoardRow/BoardRow";
export type {
  BoardColumnHeaderProps,
  BoardColumns,
  BoardGridProps,
  BoardLeadProps,
  BoardLineProps,
  BoardRowProps,
  BoardRowTone,
} from "./components/BoardRow/BoardRow";
export { BoardText, BoardTextTestId } from "./components/BoardText/BoardText";
export type {
  BoardTextKind,
  BoardTextProps,
  BoardTextTone,
} from "./components/BoardText/BoardText";
export { BoardTag, BoardTagTestId } from "./components/BoardTag/BoardTag";
export type { BoardTagProps } from "./components/BoardTag/BoardTag";
export { RowGroupHeader, RowGroupHeaderTestId } from "./components/RowGroupHeader/RowGroupHeader";
export type { RowGroupHeaderProps } from "./components/RowGroupHeader/RowGroupHeader";
export { StateGlyph, StateGlyphTestId } from "./components/StateGlyph/StateGlyph";
export type { StateGlyphProps, StateGlyphTone } from "./components/StateGlyph/StateGlyph";
export { BoardPill, BoardPillTestId } from "./components/BoardPill/BoardPill";
export type { BoardPillProps, BoardPillTone } from "./components/BoardPill/BoardPill";
export { DecisionCard, DecisionCardTestId } from "./components/DecisionCard/DecisionCard";
export type { DecisionCardProps } from "./components/DecisionCard/DecisionCard";
export { PipelineChips, PipelineChipsTestId } from "./components/PipelineChips/PipelineChips";
export type { PipelineChip, PipelineChipsProps } from "./components/PipelineChips/PipelineChips";
export { KpiStrip, KpiStripTestId } from "./components/KpiStrip/KpiStrip";
export type { Kpi, KpiStripProps } from "./components/KpiStrip/KpiStrip";
export { BriefingHero, BriefingHeroTestId } from "./components/BriefingHero/BriefingHero";
export type {
  BriefingHeroCounter,
  BriefingHeroProps,
  BriefingHeroTone,
} from "./components/BriefingHero/BriefingHero";
export { SummaryRow, SummaryRowTestId } from "./components/SummaryRow/SummaryRow";
export type { SummaryRowProps } from "./components/SummaryRow/SummaryRow";
export { PageTitle, PageTitleTestId } from "./components/PageTitle/PageTitle";
export type { PageTitleProps } from "./components/PageTitle/PageTitle";

// --- Detail sheet kit (Bridge dashboard; generic) ---
export { AnchoredSheet, AnchoredSheetTestId } from "./components/AnchoredSheet/AnchoredSheet";
export type { AnchoredSheetProps, SheetStateTone } from "./components/AnchoredSheet/AnchoredSheet";
export {
  SheetAction,
  SheetBanner,
  SheetBlock,
  SheetColumns,
  SheetPartsTestId,
  SheetSection,
  SheetText,
} from "./components/AnchoredSheet/SheetParts";
export type { SheetActionProps, SheetBannerProps } from "./components/AnchoredSheet/SheetParts";
export type { SheetTone } from "./components/AnchoredSheet/sheetTone";
export { SheetPresentationContext } from "./components/AnchoredSheet/sheetPresentation";
export type { SheetPresentation } from "./components/AnchoredSheet/sheetPresentation";
export { StatCell, StatCellGrid, StatCellTestId } from "./components/StatCell/StatCell";
export type { StatCellGridProps, StatCellProps } from "./components/StatCell/StatCell";
export { NeedsYouCard, NeedsYouCardTestId } from "./components/NeedsYouCard/NeedsYouCard";
export type { NeedsYouCardProps } from "./components/NeedsYouCard/NeedsYouCard";
export { DetailTable, DetailTableTestId } from "./components/DetailTable/DetailTable";
export type {
  DetailTableProps,
  DetailTableRow,
  DetailTableVariant,
} from "./components/DetailTable/DetailTable";
export { StackCrumbs, StackCrumbsTestId } from "./components/StackCrumbs/StackCrumbs";
export type { StackCrumb, StackCrumbsProps } from "./components/StackCrumbs/StackCrumbs";
export { Copyable, CopyableTestId } from "./components/Copyable/Copyable";
export type { CopyableProps } from "./components/Copyable/Copyable";
export { CopyableText, CopyableTextTestId } from "./components/CopyableText/CopyableText";
export type { CopyableTextProps } from "./components/CopyableText/CopyableText";
export { Meter, MeterTestId } from "./components/Meter/Meter";
export type { MeterProps, MeterTone } from "./components/Meter/Meter";
export { FeedRow, FeedRowTestId } from "./components/FeedRow/FeedRow";
export type { FeedRowProps } from "./components/FeedRow/FeedRow";
export { HealthStrip, ServiceRow, ServiceRowTestId } from "./components/ServiceRow/ServiceRow";
export type { HealthStripProps, ServiceRowProps } from "./components/ServiceRow/ServiceRow";
export { ReadingItem, ReadingItemTestId } from "./components/ReadingItem/ReadingItem";
export type { ReadingItemProps } from "./components/ReadingItem/ReadingItem";
export {
  PaperAdd,
  PaperLine,
  PaperSheet,
  PaperSheetTestId,
} from "./components/PaperSheet/PaperSheet";
export type {
  PaperAddProps,
  PaperLineProps,
  PaperSheetProps,
} from "./components/PaperSheet/PaperSheet";
export {
  ActionPalette,
  ActionPill,
  ActionPillAdd,
  ActionPillTestId,
} from "./components/ActionPill/ActionPill";
export type {
  ActionPaletteProps,
  ActionPillAddProps,
  ActionPillProps,
} from "./components/ActionPill/ActionPill";
export {
  LauncherGrid,
  LauncherTile,
  LauncherTileTestId,
} from "./components/LauncherTile/LauncherTile";
export type { LauncherGridProps, LauncherTileProps } from "./components/LauncherTile/LauncherTile";
export {
  StateDot,
  StatusRail,
  StatusRailItem,
  StatusRailNow,
  StatusRailPark,
  StatusRailTestId,
} from "./components/StatusRail/StatusRail";
export type {
  StateDotProps,
  StatusRailItemProps,
  StatusRailNowProps,
  StatusRailParkProps,
  StatusRailProps,
} from "./components/StatusRail/StatusRail";
export { BoardSection, BoardSectionTestId } from "./components/BoardSection/BoardSection";
export type { BoardSectionProps } from "./components/BoardSection/BoardSection";
export { Tile, TileDot, TileGrid, TileGridTestId } from "./components/TileGrid/TileGrid";
export type {
  TileDotProps,
  TileDotShape,
  TileDotTone,
  TileGridProps,
  TileProps,
} from "./components/TileGrid/TileGrid";
export { TimelineRow, TimelineRowTestId } from "./components/TimelineRow/TimelineRow";
export type { TimelineRowProps } from "./components/TimelineRow/TimelineRow";
export { TimelineAxis, TimelineAxisTestId } from "./components/TimelineAxis/TimelineAxis";
export type { TimelineAxisProps, TimelinePoint } from "./components/TimelineAxis/TimelineAxis";
export {
  ZibbyBubble,
  ZibbyBubbleTestId,
  type ZibbyBubbleAuthor,
  type ZibbyBubbleProps,
  ZibbyToolAxis,
  type ZibbyToolAxisProps,
  ZibbyToolRow,
  type ZibbyToolRowProps,
} from "./components/ZibbyBubble/ZibbyBubble";
export {
  ZibbyThreadEmpty,
  ZibbyThreadEmptyTestId,
  type ZibbyThreadEmptyProps,
} from "./components/ZibbyThreadEmpty/ZibbyThreadEmpty";
export {
  ZibbySessionPanel,
  ZibbySessionSection,
  ZibbySubagentGroup,
  ZibbySubagentRow,
  ZibbySessionContext,
  ZibbyContextRing,
  ZibbySessionBreadcrumb,
  ZibbySessionPanelTestId,
  type ZibbySessionPanelProps,
  type ZibbySessionSectionProps,
  type ZibbySubagentGroupProps,
  type ZibbySubagentRowProps,
  type ZibbySessionContextProps,
  type ZibbySessionBreadcrumbProps,
} from "./components/ZibbySessionPanel/ZibbySessionPanel";
export {
  ZibbySuggestions,
  ZibbySuggestionsTestId,
  type ZibbySuggestionItem,
  type ZibbySuggestionsProps,
} from "./components/ZibbySuggestions/ZibbySuggestions";
export {
  ZibbyPttButton,
  ZibbyPttButtonTestId,
  type ZibbyPttButtonProps,
} from "./components/ZibbyPttButton/ZibbyPttButton";
export {
  ZibbyComposerBar,
  ZibbyComposerInput,
  ZibbyComposerBarTestId,
  type ZibbyComposerBarProps,
  type ZibbyComposerInputProps,
} from "./components/ZibbyComposerBar/ZibbyComposerBar";
export {
  ZibbyQueue,
  ZibbyQueueRow,
  ZibbyQueueTestId,
  type ZibbyQueueProps,
  type ZibbyQueueRowProps,
} from "./components/ZibbyQueue/ZibbyQueue";
export {
  ZibbyContextChip,
  ZibbyContextChipTestId,
  type ZibbyContextChipProps,
} from "./components/ZibbyContextChip/ZibbyContextChip";
export {
  ZibbySendButton,
  ZibbyStopButton,
  ZibbyComposerButtonsTestId,
  type ZibbySendButtonProps,
  type ZibbyStopButtonProps,
} from "./components/ZibbyComposerButtons/ZibbyComposerButtons";
export {
  ZibbyFooter,
  ZibbyFooterToggle,
  ZibbyFooterTestId,
  type ZibbyFooterProps,
  type ZibbyFooterToggleProps,
} from "./components/ZibbyFooter/ZibbyFooter";
export {
  ZibbyAttachmentChip,
  ZibbyAttachmentChipTestId,
  type ZibbyAttachmentKind,
  type ZibbyAttachmentChipProps,
} from "./components/ZibbyAttachmentChip/ZibbyAttachmentChip";
export {
  ZibbyAttachmentRow,
  ZibbyAttachmentRowTestId,
  type ZibbyAttachmentRowProps,
} from "./components/ZibbyAttachmentRow/ZibbyAttachmentRow";
export { ZibbyChip, ZibbyChipTestId, type ZibbyChipProps } from "./components/ZibbyChip/ZibbyChip";

export {
  ZibbyIconButton,
  ZibbyIconButtonTestId,
} from "./components/ZibbyIconButton/ZibbyIconButton";
export type {
  ZibbyIconButtonProps,
  ZibbyIconButtonSize,
} from "./components/ZibbyIconButton/ZibbyIconButton";
export {
  ZibbyPanelHeader,
  ZibbyPanelHeaderTestId,
} from "./components/ZibbyPanelHeader/ZibbyPanelHeader";
export type { ZibbyPanelHeaderProps } from "./components/ZibbyPanelHeader/ZibbyPanelHeader";
export {
  ZibbyPresence,
  ZibbyPresenceTestId,
  type ZibbyPresenceProps,
} from "./components/ZibbyPresence/ZibbyPresence";
export {
  ZibbyVoiceDock,
  ZibbyVoiceDockTestId,
  type ZibbyVoiceDockProps,
} from "./components/ZibbyVoiceDock/ZibbyVoiceDock";
export {
  ZibbyTopBarMenu,
  ZibbyTopBarMenuTestId,
} from "./components/ZibbyTopBarMenu/ZibbyTopBarMenu";
export type {
  ZibbyTopBarMenuItem,
  ZibbyTopBarMenuProps,
} from "./components/ZibbyTopBarMenu/ZibbyTopBarMenu";
export {
  ZibbyHistoryPanel,
  ZibbyHistoryPanelTestId,
} from "./components/ZibbyHistoryPanel/ZibbyHistoryPanel";
export type {
  ZibbyHistoryGroup,
  ZibbyHistoryItemData,
  ZibbyHistoryItemStatus,
  ZibbyHistoryPanelProps,
} from "./components/ZibbyHistoryPanel/ZibbyHistoryPanel";
export { ZibbyToast, ZibbyToastTestId } from "./components/ZibbyToast/ZibbyToast";
export type { ZibbyToastProps } from "./components/ZibbyToast/ZibbyToast";

export { SectionTrack, SectionTrackTestId } from "./components/SectionTrack/SectionTrack";
export type { SectionTrackItem, SectionTrackProps } from "./components/SectionTrack/SectionTrack";
export {
  HeaderChromeTestId,
  HeaderIconButton,
  HeaderNewButton,
} from "./components/HeaderChrome/HeaderChrome";
export type {
  HeaderIconButtonProps,
  HeaderNewButtonProps,
} from "./components/HeaderChrome/HeaderChrome";
export { Splitter, SplitterTestId } from "./components/Splitter/Splitter";
export type { SplitterProps } from "./components/Splitter/Splitter";
export { TreeView, TreeViewTestId } from "./components/TreeView/TreeView";
export type { TreeNode, TreeViewProps } from "./components/TreeView/TreeView";
export { IterationGauge, IterationGaugeTestId } from "./components/IterationGauge/IterationGauge";
export type { IterationGaugeProps } from "./components/IterationGauge/IterationGauge";
export {
  LoopDiagram,
  LoopDiagramNode,
  LoopDiagramNodeTestId,
  LoopDiagramTestId,
} from "./components/LoopDiagram/LoopDiagram";
export type {
  LoopDiagramActive,
  LoopDiagramNodeProps,
  LoopDiagramNodeState,
  LoopDiagramProps,
} from "./components/LoopDiagram/LoopDiagram";
export {
  IterationTimeline,
  IterationTimelineItem,
  IterationTimelineTestId,
} from "./components/IterationTimeline/IterationTimeline";
export type {
  IterationRowTone,
  IterationTimelineItemProps,
  IterationTimelineProps,
  IterationTimelineRow,
  IterationTimelineTone,
} from "./components/IterationTimeline/IterationTimeline";

// Autonomy page (redesign v2)
export {
  RadioCard,
  RadioCardGroup,
  RadioCardGroupTestId,
  RadioCardTestId,
  type RadioCardGroupProps,
  type RadioCardProps,
  type RadioCardTone,
} from "./components/RadioCard/RadioCard";
export {
  ZibbySection,
  ZibbySectionCompanyButton,
  ZibbySectionOrbButton,
  ZibbySectionStatusButton,
  ZibbySectionTestId,
  type ZibbyStatus,
  type ZibbySectionCompanyButtonProps,
  type ZibbySectionStatusButtonProps,
  type ZibbySectionOrbButtonProps,
  type ZibbySectionProps,
} from "./components/ZibbySection/ZibbySection";
export {
  ZibbyStatusAction,
  ZibbyStatusLink,
  ZibbyStatusMenu,
  ZibbyStatusMenuTestId,
  type ZibbyStatusActionProps,
  type ZibbyStatusLinkProps,
  type ZibbyStatusMenuProps,
} from "./components/ZibbyStatusMenu/ZibbyStatusMenu";
export {
  LaneChip,
  LaneChipTestId,
  type LaneChipProps,
  type LaneChipTone,
} from "./components/LaneChip/LaneChip";
export { LaneCell, LaneCellTestId, type LaneCellProps } from "./components/LaneCell/LaneCell";
export {
  AutonomyLevelLabel,
  AutonomyLevelLabelTestId,
  autonomyLevelTextClass,
  type AutonomyLevel,
  type AutonomyLevelLabelProps,
} from "./components/AutonomyLevelLabel/AutonomyLevelLabel";
export {
  LevelChip,
  LevelGlyph,
  LevelChipTestId,
  type LevelChipProps,
  type LevelChipVariant,
  type LevelGlyphProps,
} from "./components/LevelChip/LevelChip";
export { CountPill, CountPillTestId, type CountPillProps } from "./components/CountPill/CountPill";
export {
  CascadeLegend,
  CascadeLegendTestId,
  type CascadeLegendProps,
  type CascadeLegendLabels,
} from "./components/CascadeLegend/CascadeLegend";
export {
  ScopeList,
  ScopeListTestId,
  type ScopeListProps,
  type ScopeListItem,
} from "./components/ScopeList/ScopeList";
export {
  CascadeMatrix,
  CascadeMatrixTestId,
  type CascadeMatrixProps,
  type CascadeColumn,
  type CascadeCell,
  type CascadeRow,
  type CascadeGroup,
  type CascadePickerItem,
} from "./components/CascadeMatrix/CascadeMatrix";
export {
  LaneMatrix,
  LaneHead,
  LaneMatrixTestId,
  type LaneMatrixProps,
  type LaneMatrixColumn,
  type LaneMatrixRow,
  type LaneHeadProps,
  type LaneHeadTone,
} from "./components/LaneMatrix/LaneMatrix";
export {
  UnsavedBar,
  UnsavedBarTestId,
  type UnsavedBarProps,
} from "./components/UnsavedBar/UnsavedBar";
export { KpiTile, KpiTileTestId, type KpiTileProps } from "./components/KpiTile/KpiTile";
export {
  ListHeader,
  ListHeaderTestId,
  type ListHeaderProps,
  type ListHeaderTone,
} from "./components/ListHeader/ListHeader";
export {
  ListToolbar,
  ListToolbarTestId,
  type ListToolbarProps,
  type ListToolbarChip,
} from "./components/ListToolbar/ListToolbar";
export {
  ListSection,
  ListSectionTestId,
  type ListSectionProps,
} from "./components/ListSection/ListSection";
export {
  CardSkeleton,
  CardSkeletonTestId,
  type CardSkeletonProps,
} from "./components/CardSkeleton/CardSkeleton";
export {
  SegmentedRing,
  SegmentedRingTestId,
  type SegmentedRingProps,
} from "./components/SegmentedRing/SegmentedRing";
export {
  GoalLoopCard,
  GoalLoopCardTestId,
  type GoalLoopCardProps,
  type GoalLoopCardParty,
} from "./components/GoalLoopCard/GoalLoopCard";
export {
  PluginShelf,
  PluginShelfTestId,
  type PluginShelfProps,
} from "./components/PluginShelf/PluginShelf";
export {
  MarketplaceCard,
  MarketplaceCardTestId,
  type MarketplaceCardProps,
} from "./components/MarketplaceCard/MarketplaceCard";
export { SkillTile, SkillTileTestId, type SkillTileProps } from "./components/SkillTile/SkillTile";
export {
  RegistryList,
  RegistryListTestId,
  type RegistryListProps,
} from "./components/RegistryList/RegistryList";
export {
  RegistryRow,
  RegistryRowTestId,
  type RegistryRowProps,
} from "./components/RegistryRow/RegistryRow";
export { ListCard, ListCardTestId, type ListCardProps } from "./components/ListCard/ListCard";
export { SemiGauge, SemiGaugeTestId, type SemiGaugeProps } from "./components/SemiGauge/SemiGauge";
export {
  AvatarStack,
  AvatarStackTestId,
  type AvatarStackProps,
} from "./components/AvatarStack/AvatarStack";
export { MiniTree, MiniTreeTestId, type MiniTreeProps } from "./components/MiniTree/MiniTree";
export {
  SegmentedBar,
  SegmentedBarTestId,
  type SegmentedBarProps,
} from "./components/SegmentedBar/SegmentedBar";
export { CountGrid, CountGridTestId, type CountGridProps } from "./components/CountGrid/CountGrid";
export { StatCells, StatCellsTestId, type StatCellsProps } from "./components/StatCells/StatCells";
export { OrgChart, OrgChartTestId, type OrgChartProps } from "./components/OrgChart/OrgChart";
export { CodeTile, CodeTileTestId, type CodeTileProps } from "./components/CodeTile/CodeTile";
export {
  LogoUpload,
  LogoUploadTestId,
  type LogoUploadProps,
  type LogoUploadRadius,
} from "./components/LogoUpload/LogoUpload";
export {
  InlineEditableText,
  InlineEditableTextTestId,
  type InlineEditableTextProps,
} from "./components/InlineEditableText/InlineEditableText";
export type { AvatarStackItem } from "./components/AvatarStack/AvatarStack";
export type { MiniTreeRow } from "./components/MiniTree/MiniTree";
export type { SegmentedBarSegment, SegmentedBarTone } from "./components/SegmentedBar/SegmentedBar";
export type { CountGridItem } from "./components/CountGrid/CountGrid";
export type { StatCellsItem } from "./components/StatCells/StatCells";

export {
  ConnectionTile,
  ConnectionAddTile,
  ConnectionTileTestId,
  type ConnectionTileProps,
  type ConnectionAddTileProps,
  type ConnectionTileOrigin,
  type ConnectionTileHealth,
} from "./components/ConnectionTile/ConnectionTile";
export {
  ConnectionRibbon,
  ConnectionRibbonTestId,
  type ConnectionRibbonProps,
  type ConnectionRibbonItem,
} from "./components/ConnectionRibbon/ConnectionRibbon";
export {
  ConnectionStrip,
  ConnectionStripTestId,
  type ConnectionStripProps,
} from "./components/ConnectionStrip/ConnectionStrip";
export {
  EntityHeader,
  EntityLogo,
  EntityLogoTestId,
  type EntityLogoProps,
  EntityHeaderTestId,
  type EntityHeaderProps,
  type EntityHeaderVariant,
} from "./components/EntityHeader/EntityHeader";
export {
  BudgetBars,
  BudgetBarsTestId,
  type BudgetBarsProps,
  type BudgetBarsItem,
} from "./components/BudgetBars/BudgetBars";
export {
  ListEmptyRow,
  ListEmptyRowTestId,
  type ListEmptyRowProps,
} from "./components/ListEmptyRow/ListEmptyRow";
export {
  Monogram,
  MonogramTestId,
  monogramHue,
  monogramInitials,
  type MonogramProps,
} from "./components/Monogram/Monogram";
export {
  PortraitCard,
  PortraitCardTestId,
  type PortraitCardProps,
  type PortraitCardStat,
} from "./components/PortraitCard/PortraitCard";
export {
  WorkflowPipelineCard,
  WorkflowPipelineCardTestId,
  type WorkflowPipelineCardProps,
  type WorkflowPipelineNode,
} from "./components/WorkflowPipelineCard/WorkflowPipelineCard";
export {
  FlowTilePair,
  FlowTilePairTestId,
  type FlowTilePairProps,
  type FlowTile,
} from "./components/FlowTilePair/FlowTilePair";
export {
  MiniTimeline,
  MiniTimelineTestId,
  type MiniTimelineProps,
} from "./components/MiniTimeline/MiniTimeline";

// Settings kit (redesign v2) — page frame, panel, row, note, badge
export { SettingsLayout, SettingsLayoutTestId } from "./components/SettingsLayout/SettingsLayout";
export type {
  SettingsLayoutAnchor,
  SettingsLayoutLinkComponent,
  SettingsLayoutNavItem,
  SettingsLayoutProps,
} from "./components/SettingsLayout/SettingsLayout";
export { SettingsPanel, SettingsPanelTestId } from "./components/SettingsPanel/SettingsPanel";
export type {
  SettingsPanelProps,
  SettingsPanelTone,
} from "./components/SettingsPanel/SettingsPanel";
export { SettingsRow, SettingsRowTestId } from "./components/SettingsRow/SettingsRow";
export type { SettingsRowProps } from "./components/SettingsRow/SettingsRow";
export { SettingsNote, SettingsNoteTestId } from "./components/SettingsNote/SettingsNote";
export type { SettingsNoteProps, SettingsNoteTone } from "./components/SettingsNote/SettingsNote";
export { StatusBadge, StatusBadgeTestId } from "./components/StatusBadge/StatusBadge";
export type { StatusBadgeProps, StatusBadgeTone } from "./components/StatusBadge/StatusBadge";
export {
  BudgetGauge,
  BudgetGaugeTestId,
  type BudgetGaugeProps,
  type BudgetGaugeRow,
} from "./components/BudgetGauge/BudgetGauge";
export {
  DenseRow,
  DenseRowList,
  DenseRowTestId,
  type DenseRowProps,
  type DenseRowListProps,
} from "./components/DenseRow/DenseRow";
export { RadioMatrix, RadioMatrixTestId } from "./components/RadioMatrix/RadioMatrix";
export type {
  RadioMatrixColumn,
  RadioMatrixProps,
  RadioMatrixRow,
} from "./components/RadioMatrix/RadioMatrix";

export {
  SettingsOptionCard,
  SettingsOptionCardTestId,
  SettingsOptionGroup,
} from "./components/SettingsOptionCard";
export type {
  SettingsOptionCardProps,
  SettingsOptionGroupProps,
} from "./components/SettingsOptionCard";
export { SettingsStepper, SettingsStepperTestId } from "./components/SettingsStepper";
export type { SettingsStepperProps } from "./components/SettingsStepper";
export { SettingsDuration, SettingsDurationTestId } from "./components/SettingsDuration";
export type { SettingsDurationProps } from "./components/SettingsDuration";
export { SettingsTable, SettingsTableTestId } from "./components/SettingsTable";
export type { SettingsTableProps, SettingsTableRow } from "./components/SettingsTable";
export {
  DecisionCardStack,
  DecisionCardStackTestId,
} from "./components/DecisionCardStack/DecisionCardStack";
export type { DecisionCardStackProps } from "./components/DecisionCardStack/DecisionCardStack";
export { WideSplit, WideSplitTestId } from "./components/WideSplit/WideSplit";
export type { WideSplitProps } from "./components/WideSplit/WideSplit";
export { StickyLabel, StickyLabelTestId } from "./components/StickyLabel/StickyLabel";
export type { StickyLabelProps } from "./components/StickyLabel/StickyLabel";
export {
  UsageBox,
  UsageGauge,
  UsageGauges,
  UsageTable,
  UsageTableRow,
  UsageBlockTestId,
} from "./components/UsageBlock/UsageBlock";
export type { UsageGaugeProps } from "./components/UsageBlock/UsageBlock";
export {
  DashedBanner,
  DashedBannerTestId,
  type DashedBannerProps,
} from "./components/DashedBanner/DashedBanner";
