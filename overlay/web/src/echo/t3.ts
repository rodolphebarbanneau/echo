/**
 * Sole adapter module importing upstream T3 Code web UI primitives, components, and state hooks (Spec 3.1, G14).
 * Every other file under `overlay/web/src/echo/` imports from `./t3` or `../t3` — NEVER directly from `~/components/*` or `~/state/*`.
 */
export { cn } from "~/lib/utils";
export { navigateHistory } from "~/navigationHistory";
export { T3Wordmark } from "~/components/T3Wordmark";
export { default as ChatView } from "~/components/ChatView";
export { default as ChatMarkdown } from "~/components/ChatMarkdown";
export { CommandBlock } from "~/components/CommandBlock";
export { WorkspacePageHeader } from "~/components/WorkspacePageHeader";
export { WorkspacePageContainer } from "~/components/WorkspacePageContainer";
export {
  WorkspaceBreadcrumb,
  WorkspaceBreadcrumbItem,
  WorkspaceBreadcrumbSeparator,
  WorkspaceBreadcrumbText,
} from "~/components/WorkspaceBreadcrumb";
export { SidebarChromeFooter } from "~/components/sidebar/SidebarChrome";
export { Alert, AlertAction, AlertDescription, AlertTitle } from "~/components/ui/alert";
export {
  AlertDialog,
  AlertDialogAction,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "~/components/ui/alert-dialog";
export { Badge } from "~/components/ui/badge";
export { Button, InlineButton } from "~/components/ui/button";
export { Checkbox } from "~/components/ui/checkbox";
export {
  Collapsible,
  CollapsiblePanel,
  CollapsibleTrigger,
} from "~/components/ui/collapsible";
export {
  CollapsibleSectionHeader,
  SectionHeaderStatus,
} from "~/components/ui/collapsible-section-header";
export {
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
export {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "~/components/ui/empty";
export { Input } from "~/components/ui/input";
export { Kbd, KbdGroup } from "~/components/ui/kbd";
export {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuItemDetail,
  MenuItemLabel,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSearchInput,
  MenuSeparator,
  MenuShortcut,
  MenuTrigger,
} from "~/components/ui/menu";
export {
  NumberField,
  NumberFieldDecrement,
  NumberFieldGroup,
  NumberFieldIncrement,
  NumberFieldInput,
} from "~/components/ui/number-field";
export {
  Popover,
  PopoverClose,
  PopoverPopup,
  PopoverTitle,
  PopoverTrigger,
} from "~/components/ui/popover";
export { QRCodeSvg } from "~/components/ui/qr-code";
export { RefreshIcon } from "~/components/ui/refresh-icon";
export { ScrollArea } from "~/components/ui/scroll-area";
export {
  Select,
  SelectGroup,
  SelectGroupLabel,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
export { Separator } from "~/components/ui/separator";
export { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
export {
  Sheet,
  SheetDescription,
  SheetHeader,
  SheetPopup,
  SheetTitle,
} from "~/components/ui/sheet";
export {
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarHeader,
  SidebarInset,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarTrigger,
  useSidebarMobile,
} from "~/components/ui/sidebar";
export { Skeleton } from "~/components/ui/skeleton";
export { Spinner } from "~/components/ui/spinner";
export { Switch } from "~/components/ui/switch";
export {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "~/components/ui/table";
export { Textarea } from "~/components/ui/textarea";
export { toastManager } from "~/components/ui/toast";
export { Toggle, ToggleGroup, ToggleGroupItem } from "~/components/ui/toggle-group";
export { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
export {
  WizardFooter,
  WizardHeader,
  WizardPopup,
  WizardSteps,
} from "~/components/ui/wizard";
export { useProjects as useT3Projects, useThreadShells as useT3ThreadShells } from "~/state/entities";
export { scopeThreadRef } from "@t3tools/client-runtime/environment";
export type { SidebarRouteReveal } from "~/components/sidebar/routeReveal";
