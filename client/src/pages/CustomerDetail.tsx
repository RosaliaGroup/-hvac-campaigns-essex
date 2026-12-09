import EmailThreadList from "@/components/EmailThreadList";
import ContactProfilePanel from "@/components/ContactProfilePanel";
import { useState, type ReactNode } from "react";
import { useLocation, useParams } from "wouter";
import { trpc } from "@/lib/trpc";
import DashboardLayout from "@/components/DashboardLayout";
import InternalNav from "@/components/InternalNav";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useToast } from "@/hooks/use-toast";
import AppointmentDialog, {
  type EditableAppointment,
} from "@/components/AppointmentDialog";
import PropertyLinkSection from "@/components/PropertyLinkSection";
import { customerAppointmentDefaults } from "@/lib/appointmentDefaults";
import { JOB_STATUS_META, formatMoney } from "@/lib/jobPresentation";
import { resolveCustomerIdentity } from "@/lib/customerIdentity";
import {
  formatDisplayName,
  formatAddress,
  formatStateCode,
} from "@shared/nameFormat";
import { jobRoute, opportunityRoute } from "@/lib/customerNavigation";
import ConversationPreview from "@/components/sms/ConversationPreview";
import { CallButton, CallHistoryCard } from "@/components/calls/ClickToCall";
import { AssignmentCard } from "@/components/AssignmentCard";
import { isSalesUser } from "@shared/salesAccess";
import {
  StartEstimateButton,
  TieredEstimateList,
  EstimatesIcon,
} from "@/components/estimates/estimateEntry";
import { internalSmsConversationPath } from "@/lib/internalSms";
import { Briefcase } from "lucide-react";
import {
  ArrowLeft,
  Building2,
  Calendar,
  Home,
  Mail,
  MapPin,
  MessageSquare,
  Pencil,
  Phone,
  PhoneCall,
  Plus,
  Star,
  Trash2,
  UserRound,
  Zap,
  RefreshCw,
  CheckCircle2,
  XCircle,
  Plug,
  Link2,
  Loader2,
  Target,
  FileText,
  Receipt,
  Hash,
  Tag,
  DollarSign,
  Wallet,
  Clock,
  DownloadCloud,
} from "lucide-react";
import { useAuth } from "@/_core/hooks/useAuth";
import { resolveNavRole } from "@/lib/navigation";

function formatDate(date: Date | string | null | undefined) {
  if (!date) return "—";
  return new Date(date).toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  });
}

const APPT_STATUS: Record<string, string> = {
  pending: "bg-amber-100 text-amber-700",
  confirmed: "bg-green-100 text-green-700",
  completed: "bg-gray-100 text-gray-600",
  cancelled: "bg-red-100 text-red-700",
  rescheduled: "bg-blue-100 text-blue-700",
};

const OPP_STAGE: Record<string, string> = {
  new: "bg-gray-100 text-gray-700",
  proposal_sent: "bg-blue-100 text-blue-700",
  pending: "bg-amber-100 text-amber-700",
  won: "bg-green-100 text-green-700",
  lost: "bg-red-100 text-red-700",
};

const DOC_STATUS: Record<string, string> = {
  // estimate statuses
  pending: "bg-amber-100 text-amber-700",
  accepted: "bg-green-100 text-green-700",
  closed: "bg-gray-100 text-gray-600",
  rejected: "bg-red-100 text-red-700",
  expired: "bg-orange-100 text-orange-700",
  // invoice statuses
  paid: "bg-green-100 text-green-700",
  partial: "bg-amber-100 text-amber-700",
  unpaid: "bg-red-100 text-red-700",
  void: "bg-gray-100 text-gray-500 line-through",
};

/** Compact meta line used by the QBO-relationship tabs (project ref + QBO ref + address). */
function MetaLine({
  items,
}: {
  items: Array<{ icon: ReactNode; label: string } | null>;
}) {
  const shown = items.filter(Boolean) as Array<{
    icon: ReactNode;
    label: string;
  }>;
  if (shown.length === 0) return null;
  return (
    <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
      {shown.map((it, i) => (
        <span key={i} className="inline-flex items-center gap-1">
          {it.icon}
          {it.label}
        </span>
      ))}
    </div>
  );
}

const EMPTY_PROPERTY = {
  label: "",
  addressLine1: "",
  addressLine2: "",
  city: "",
  state: "NJ",
  zip: "",
  propertyType: "residential" as "residential" | "commercial",
  squareFeet: "",
  existingSystem: "",
  isPrimary: false,
};

export default function CustomerDetail() {
  const params = useParams<{ id: string }>();
  const customerId = parseInt(params.id || "0");
  const [, navigate] = useLocation();
  const { toast } = useToast();
  // Sales reps: contact, properties, appointments and calls only — no money/QuickBooks.
  const isSales = isSalesUser(useAuth().user as { teamRole?: string } | null);

  const { data, isLoading, refetch } = trpc.customers.getById.useQuery(
    { id: customerId },
    { enabled: customerId > 0, retry: false }
  );

  const [tab, setTab] = useState("timeline");
  const linkedContact = trpc.crmCommunications.contactForCustomer.useQuery(
    { customerId },
    { enabled: customerId > 0 }
  );
  const messages = trpc.crmCommunications.timeline.useQuery(
    { externalContactId: linkedContact.data?.id ?? 0 },
    { enabled: Boolean(linkedContact.data), refetchInterval: 30000 }
  );
  const [editOpen, setEditOpen] = useState(false);
  const [editForm, setEditForm] = useState({
    firstName: "",
    lastName: "",
    companyName: "",
    email: "",
    phone: "",
    altPhone: "",
    notes: "",
    status: "active" as "active" | "inactive" | "archived",
    type: "residential" as "residential" | "commercial",
  });

  const [propOpen, setPropOpen] = useState(false);
  const [editingPropId, setEditingPropId] = useState<number | null>(null);
  const [propForm, setPropForm] = useState({ ...EMPTY_PROPERTY });
  const [apptOpen, setApptOpen] = useState(false);
  const [editingAppt, setEditingAppt] = useState<EditableAppointment | null>(
    null
  );
  // Property explicitly chosen for a new appointment (null → prefill the primary property).
  const [apptPropertyId, setApptPropertyId] = useState<number | null>(null);

  const updateCustomer = trpc.customers.update.useMutation({
    onSuccess: () => {
      toast({ title: "Customer updated" });
      setEditOpen(false);
      refetch();
    },
    onError: err =>
      toast({
        title: "Update failed",
        description: err.message,
        variant: "destructive",
      }),
  });
  const [oppOpen, setOppOpen] = useState(false);
  const [oppType, setOppType] = useState<"residential" | "commercial">(
    "commercial"
  );
  const [oppAddress, setOppAddress] = useState("");
  const createOpportunity = trpc.opportunities.commercial.create.useMutation({
    onSuccess: () => {
      setOppOpen(false);
      setOppAddress("");
      refetch();
    },
  });
  const addProperty = trpc.customers.addProperty.useMutation({
    onSuccess: () => {
      toast({ title: "Property added" });
      setPropOpen(false);
      refetch();
    },
    onError: err =>
      toast({
        title: "Could not add property",
        description: err.message,
        variant: "destructive",
      }),
  });
  const updateProperty = trpc.customers.updateProperty.useMutation({
    onSuccess: () => {
      toast({ title: "Property updated" });
      setPropOpen(false);
      refetch();
    },
    onError: err =>
      toast({
        title: "Update failed",
        description: err.message,
        variant: "destructive",
      }),
  });
  const deleteProperty = trpc.customers.deleteProperty.useMutation({
    onSuccess: () => {
      toast({ title: "Property deleted" });
      refetch();
    },
    onError: err =>
      toast({
        title: "Cannot delete property",
        description: err.message,
        variant: "destructive",
      }),
  });

  if (isLoading) {
    return (
      <DashboardLayout>
        <InternalNav />
        <p className="p-8 text-sm text-muted-foreground">Loading customer…</p>
      </DashboardLayout>
    );
  }
  if (!data) {
    return (
      <DashboardLayout>
        <InternalNav />
        <div className="p-8 space-y-3">
          <p className="text-sm text-muted-foreground">Customer not found.</p>
          <Button variant="outline" onClick={() => navigate("/customers")}>
            <ArrowLeft className="h-4 w-4 mr-1" /> Back to Customers
          </Button>
        </div>
      </DashboardLayout>
    );
  }

  const {
    customer,
    properties,
    appointments,
    leads,
    captures,
    callLogs,
    rebateCalculations,
    opportunities,
    estimates,
    invoices,
    counts,
    summary,
  } = data;

  // Display-only identity: prefers structured fields, falls back to the composite
  // QBO name parser. Never writes back to the stored customer record.
  const identity = resolveCustomerIdentity(customer);
  const primaryProp = properties.find(p => p.isPrimary) ?? properties[0];
  const primaryAddress = primaryProp
    ? [
        formatAddress(primaryProp.addressLine1),
        formatDisplayName(primaryProp.city),
        formatStateCode(primaryProp.state),
        primaryProp.zip,
      ]
        .filter(Boolean)
        .join(", ")
    : identity.serviceAddress
      ? formatAddress(identity.serviceAddress)
      : identity.serviceAddress;

  const openEdit = () => {
    setEditForm({
      firstName: customer.firstName || "",
      lastName: customer.lastName || "",
      companyName: customer.companyName || "",
      email: customer.email || "",
      phone: customer.phone || "",
      altPhone: customer.altPhone || "",
      notes: customer.notes || "",
      status: customer.status,
      type: customer.type,
    });
    setEditOpen(true);
  };

  const openAddProperty = () => {
    setEditingPropId(null);
    setPropForm({
      ...EMPTY_PROPERTY,
      propertyType: customer.type,
      isPrimary: properties.length === 0,
    });
    setPropOpen(true);
  };

  const openEditProperty = (p: (typeof properties)[number]) => {
    setEditingPropId(p.id);
    setPropForm({
      label: p.label || "",
      addressLine1: p.addressLine1,
      addressLine2: p.addressLine2 || "",
      city: p.city || "",
      state: p.state || "NJ",
      zip: p.zip || "",
      propertyType: p.propertyType,
      squareFeet: p.squareFeet ? String(p.squareFeet) : "",
      existingSystem: p.existingSystem || "",
      isPrimary: p.isPrimary,
    });
    setPropOpen(true);
  };

  const saveProperty = () => {
    if (!propForm.addressLine1.trim()) {
      toast({ title: "Address is required", variant: "destructive" });
      return;
    }
    const payload = {
      label: propForm.label || null,
      addressLine1: propForm.addressLine1,
      addressLine2: propForm.addressLine2 || null,
      city: propForm.city || null,
      state: propForm.state || null,
      zip: propForm.zip || null,
      propertyType: propForm.propertyType,
      squareFeet: propForm.squareFeet ? parseInt(propForm.squareFeet) : null,
      existingSystem: propForm.existingSystem || null,
      isPrimary: propForm.isPrimary,
    };
    if (editingPropId) updateProperty.mutate({ id: editingPropId, ...payload });
    else addProperty.mutate({ customerId, ...payload });
  };

  const qbLabel: Record<string, string> = {
    not_synced: "Not synced",
    pending: "Sync pending",
    synced: "Synced",
    error: "Sync error",
  };

  return (
    <DashboardLayout>
      <InternalNav />
      <div className="space-y-6 p-6">
        <div className="flex items-start justify-between gap-4">
          <div className="space-y-1">
            <Button
              variant="ghost"
              size="sm"
              onClick={() => navigate("/customers")}
              className="-ml-2 text-muted-foreground"
            >
              <ArrowLeft className="h-4 w-4 mr-1" /> Contacts
            </Button>
            <h1 className="text-2xl font-bold flex items-center gap-2">
              {customer.type === "commercial" ? (
                <Building2 className="h-6 w-6 text-[#1e3a5f]" />
              ) : (
                <UserRound className="h-6 w-6 text-[#1e3a5f]" />
              )}
              {formatDisplayName(identity.name)}
            </h1>
            {(identity.projectReference ||
              (identity.derivedFromComposite && identity.serviceAddress)) && (
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted-foreground">
                {identity.projectReference && (
                  <span className="inline-flex items-center gap-1">
                    <Tag className="h-3.5 w-3.5" /> Project{" "}
                    {identity.projectReference}
                  </span>
                )}
                {identity.serviceAddress && (
                  <span className="inline-flex items-center gap-1">
                    <MapPin className="h-3.5 w-3.5" />{" "}
                    {formatAddress(identity.serviceAddress)}
                  </span>
                )}
              </div>
            )}
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <Badge variant="secondary" className="capitalize">
                {data.classification.serviceType}
              </Badge>
              <Badge
                variant="secondary"
                className={
                  customer.status === "active"
                    ? "bg-green-100 text-green-700"
                    : "bg-gray-100 text-gray-600"
                }
              >
                {customer.status}
              </Badge>
              {/* QuickBooks status — display only until Phase 2 */}
              {!isSales && (
                <Badge variant="outline" className="text-muted-foreground">
                  QuickBooks:{" "}
                  {qbLabel[customer.quickbooksSyncStatus] ??
                    customer.quickbooksSyncStatus}
                </Badge>
              )}
              {customer.source && (
                <span className="text-muted-foreground">
                  Source: {customer.source}
                </span>
              )}
            </div>
          </div>
          <Button variant="outline" onClick={openEdit}>
            <Pencil className="h-4 w-4 mr-1" /> Edit
          </Button>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-[280px_minmax(0,1fr)] gap-5 items-start">
          <div className="min-w-0 space-y-4">
            <aside className="rounded-md border bg-white p-5 space-y-5">
              <div className="border-b pb-4 space-y-2">
                <div className="h-12 w-12 rounded-full bg-[#eaf0f6] flex items-center justify-center text-[#33475b] font-semibold">
                  {(customer.firstName || identity.name).slice(0, 1)}
                  {customer.lastName?.slice(0, 1)}
                </div>
                <h2 className="font-semibold text-lg text-[#33475b]">
                  {formatDisplayName(identity.name)}
                </h2>
                <p className="text-sm text-[#007a8c] break-all">
                  {customer.email}
                </p>
              </div>
              <AssignmentCard type="customer" id={customerId} label={formatDisplayName(identity.name)} phone={customer.phone} />
              <h2 className="font-semibold text-[#33475b]">
                About this contact
              </h2>
              <div className="flex flex-wrap gap-2">
                <CallButton phone={customer.phone} customerId={customerId} />
                {(
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() =>
                    navigate(
                      `/contacts/communications?customerId=${customerId}`
                    )
                  }
                >
                  <Mail className="h-4 w-4 mr-1" />
                  Email / SMS
                </Button>
                )}
                <Button size="sm" variant="outline" onClick={openEdit}>
                  Edit
                </Button>
              </div>
              <dl className="text-sm space-y-4">
                {[
                  ["Email", customer.email],
                  ["Phone", customer.phone],
                  ["Company", customer.companyName],
                  ["Lifecycle stage", data.classification.lifecycle],
                  ["Contact role", data.classification.contactRole],
                  ["Service type", data.classification.serviceType],
                  ["Source", customer.source],
                ].map(([label, value]) => (
                  <div key={label}>
                    <dt className="text-xs text-slate-500 mb-1">{label}</dt>
                    <dd className="break-words">{value || "—"}</dd>
                  </div>
                ))}
              </dl>
              <p className="text-xs text-slate-500">
                Email correspondence alone does not establish a sales
                relationship.
              </p>
            </aside>
            {!isSales && <div>
              <ContactProfilePanel
                key={customerId}
                customerId={customerId}
                companyName={customer.companyName}
              />
            </div>}
          </div>
          <main className="min-w-0 space-y-4">
            {!isSales && (
              <SummaryCards
                summary={summary}
                customer={customer}
                qbLabel={qbLabel}
                onSelectTab={setTab}
              />
            )}
            {/* Keep customer-level QuickBooks sync visible on every tab, especially Activities.
                This uses the existing duplicate-aware push/link/resolve workflow. */}
            {!isSales && (
              <section aria-label="QuickBooks customer sync">
                <QuickBooksCard
                  customer={customer}
                  customerId={customerId}
                  onChange={refetch}
                />
              </section>
            )}
            <Tabs value={tab} onValueChange={setTab}>
              <TabsList className="flex-wrap h-auto">
                <TabsTrigger value="timeline">Activities</TabsTrigger>
                <TabsTrigger value="summary">Overview</TabsTrigger>
                <TabsTrigger value="properties">
                  Properties ({counts.properties})
                </TabsTrigger>
                {!isSales && (
                  <>
                    <TabsTrigger value="jobs">Jobs ({counts.jobs})</TabsTrigger>
                    <TabsTrigger value="opportunities">
                      Opportunities ({counts.opportunities})
                    </TabsTrigger>
                    <TabsTrigger value="estimates">
                      Estimates / Proposals ({counts.estimates})
                    </TabsTrigger>
                    <TabsTrigger value="invoices">
                      Invoices ({counts.invoices})
                    </TabsTrigger>
                  </>
                )}
              </TabsList>

              <TabsContent value="summary" className="space-y-4">
                <Card>
                  <CardContent className="pt-6 grid grid-cols-1 md:grid-cols-3 gap-4 text-sm">
                    <div className="flex items-center gap-2">
                      <Phone className="h-4 w-4 text-[#1e3a5f]" />
                      {customer.phone ? (
                        <a
                          href={`tel:${customer.phone}`}
                          className="hover:underline"
                        >
                          {customer.phone}
                        </a>
                      ) : (
                        <span className="text-muted-foreground">No phone</span>
                      )}
                      {customer.altPhone && (
                        <span className="text-muted-foreground">
                          · alt {customer.altPhone}
                        </span>
                      )}
                      {customer.phone && (
                        <Button
                          size="sm"
                          variant="ghost"
                          className="h-6 px-2 text-xs"
                          onClick={() =>
                            navigate(
                              isSales
                                ? `/contacts/communications?customerId=${customerId}&compose=sms`
                                : internalSmsConversationPath(customer.phone)
                            )
                          }
                          title="Text via Mechanical Enterprise (Telnyx)"
                        >
                          <MessageSquare className="h-3.5 w-3.5 mr-1" /> Text
                        </Button>
                      )}
                    </div>
                    <div className="flex items-center gap-2">
                      <Mail className="h-4 w-4 text-[#1e3a5f]" />
                      {customer.email ? (
                        <a
                          href={`/contacts/communications?customerId=${customerId}`}
                          className="hover:underline"
                        >
                          {customer.email}
                        </a>
                      ) : (
                        <span className="text-muted-foreground">No email</span>
                      )}
                    </div>
                    <div className="flex items-center gap-2 text-muted-foreground">
                      <Calendar className="h-4 w-4" /> Customer since{" "}
                      {formatDate(customer.createdAt)}
                    </div>
                  </CardContent>
                </Card>

                <ContactNotesCard
                  key={`notes-${customerId}`}
                  initial={customer.notes || ""}
                  saving={updateCustomer.isPending}
                  onSave={notes => updateCustomer.mutate({ id: customerId, notes })}
                />

                <CallHistoryCard phone={customer.phone} customerId={customerId} />

                {/* SMS Conversation — recent internal thread (only shown if history exists) */}
                <ConversationPreview phone={customer.phone} />
              </TabsContent>

              <TabsContent value="properties">
                <Card>
                  <CardHeader className="flex flex-row items-center justify-between space-y-0">
                    <CardTitle className="text-base flex items-center gap-2">
                      <MapPin className="h-4 w-4 text-[#1e3a5f]" /> Properties (
                      {properties.length})
                    </CardTitle>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={openAddProperty}
                    >
                      <Plus className="h-4 w-4 mr-1" /> Add Property
                    </Button>
                  </CardHeader>
                  <CardContent className="space-y-3">
                    {properties.length === 0
                      ? (() => {
                          const unlinked = appointments.filter(
                            a =>
                              a.propertyId == null &&
                              (a.propertyAddress ?? "").trim()
                          );
                          return unlinked.length > 0 ? (
                            <div className="space-y-3 rounded-lg border border-amber-300 bg-amber-50 p-3">
                              <p className="text-sm font-medium text-amber-900">
                                This customer has appointments with an address
                                but no linked Property.
                              </p>
                              <p className="text-xs text-amber-800">
                                Reconcile each below — link an existing property
                                or create one from the appointment address.
                                Nothing is created automatically.
                              </p>
                              {unlinked.map(a => (
                                <PropertyLinkSection
                                  key={a.id}
                                  appointment={a}
                                  customerId={customerId}
                                  onChanged={() => refetch()}
                                  hideHeading
                                />
                              ))}
                            </div>
                          ) : (
                            <p className="text-sm text-muted-foreground">
                              No properties on file yet.
                            </p>
                          );
                        })()
                      : properties.map(p => (
                          <div
                            key={p.id}
                            className="flex items-start justify-between gap-3 border rounded-lg p-3"
                          >
                            <div className="text-sm space-y-0.5">
                              <div className="font-medium flex items-center gap-2">
                                {p.propertyType === "commercial" ? (
                                  <Building2 className="h-4 w-4 text-muted-foreground" />
                                ) : (
                                  <Home className="h-4 w-4 text-muted-foreground" />
                                )}
                                {p.label
                                  ? formatDisplayName(p.label)
                                  : p.propertyType === "commercial"
                                    ? "Commercial site"
                                    : "Residence"}
                                {p.isPrimary && (
                                  <Badge
                                    variant="secondary"
                                    className="bg-blue-100 text-blue-700"
                                  >
                                    <Star className="h-3 w-3 mr-0.5" /> Primary
                                  </Badge>
                                )}
                              </div>
                              <div className="text-muted-foreground">
                                {formatAddress(p.addressLine1)}
                                {p.addressLine2
                                  ? `, ${formatAddress(p.addressLine2)}`
                                  : ""}
                                {p.city ? `, ${formatDisplayName(p.city)}` : ""}
                                {p.state
                                  ? `, ${formatStateCode(p.state)}`
                                  : ""}{" "}
                                {p.zip || ""}
                              </div>
                              {(p.squareFeet || p.existingSystem) && (
                                <div className="text-xs text-muted-foreground">
                                  {p.squareFeet
                                    ? `${p.squareFeet.toLocaleString()} sq ft`
                                    : ""}
                                  {p.squareFeet && p.existingSystem
                                    ? " · "
                                    : ""}
                                  {p.existingSystem || ""}
                                </div>
                              )}
                            </div>
                            <div className="flex gap-1 shrink-0">
                              <Button
                                size="sm"
                                variant="outline"
                                onClick={() => {
                                  setEditingAppt(null);
                                  setApptPropertyId(p.id);
                                  setApptOpen(true);
                                }}
                              >
                                <Calendar className="h-4 w-4 mr-1" /> Schedule
                              </Button>
                              <Button
                                size="icon"
                                variant="ghost"
                                onClick={() => openEditProperty(p)}
                              >
                                <Pencil className="h-4 w-4" />
                              </Button>
                              <Button
                                size="icon"
                                variant="ghost"
                                onClick={() =>
                                  deleteProperty.mutate({ id: p.id })
                                }
                              >
                                <Trash2 className="h-4 w-4 text-red-500" />
                              </Button>
                            </div>
                          </div>
                        ))}
                  </CardContent>
                </Card>
              </TabsContent>

              <TabsContent value="jobs">
                <CustomerJobsTab
                  customerId={customerId}
                  properties={properties}
                />
              </TabsContent>

              <TabsContent value="opportunities">
                <div className="mb-3 flex justify-end">
                  <button
                    type="button"
                    onClick={() => setOppOpen(true)}
                    className="rounded-md bg-primary px-3 py-1.5 text-sm font-medium text-primary-foreground hover:opacity-90"
                  >
                    + Add Opportunity
                  </button>
                </div>
                <Card>
                  <CardContent className="pt-6 space-y-3">
                    {opportunities.length === 0 ? (
                      <p className="text-sm text-muted-foreground">
                        No opportunities linked to this customer.
                      </p>
                    ) : (
                      opportunities.map(o => (
                        <div
                          key={o.id}
                          className="flex items-start justify-between gap-3 border rounded-lg p-3 text-sm cursor-pointer hover:bg-muted/50"
                          onClick={() => navigate(opportunityRoute(o))}
                        >
                          <div className="min-w-0">
                            <div className="font-medium flex items-center gap-2">
                              <Target className="h-3.5 w-3.5 text-[#1e3a5f] shrink-0" />
                              <span className="truncate">{o.title}</span>
                            </div>
                            <MetaLine
                              items={[
                                {
                                  icon: <Calendar className="h-3.5 w-3.5" />,
                                  label: formatDate(o.closedAt ?? o.createdAt),
                                },
                                o.projectReference
                                  ? {
                                      icon: <Tag className="h-3.5 w-3.5" />,
                                      label: o.projectReference,
                                    }
                                  : null,
                                o.quickbooksReference
                                  ? {
                                      icon: <Hash className="h-3.5 w-3.5" />,
                                      label: `QBO Estimate ${o.quickbooksReference}`,
                                    }
                                  : null,
                                primaryAddress
                                  ? {
                                      icon: <MapPin className="h-3.5 w-3.5" />,
                                      label: primaryAddress,
                                    }
                                  : null,
                              ]}
                            />
                          </div>
                          <div className="flex flex-col items-end gap-1 shrink-0">
                            <Badge
                              variant="secondary"
                              className={OPP_STAGE[o.stage] ?? ""}
                            >
                              {o.stage.replace(/_/g, " ")}
                            </Badge>
                            <span className="font-semibold">
                              {formatMoney(Number(o.amount))}
                            </span>
                          </div>
                        </div>
                      ))
                    )}
                  </CardContent>
                </Card>
              </TabsContent>

              <TabsContent value="estimates" className="space-y-4">
                {/* Task 8B — CRM-authored tiered estimates + entry point to the builder. */}
                <Card>
                  <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-3">
                    <CardTitle className="text-base flex items-center gap-2">
                      <EstimatesIcon className="h-4 w-4 text-[#1e3a5f]" />{" "}
                      Tiered Estimates
                    </CardTitle>
                    <StartEstimateButton
                      customerId={customerId}
                      defaultTitle={`Estimate for ${formatDisplayName(identity.name)}`}
                    />
                  </CardHeader>
                  <CardContent>
                    <TieredEstimateList
                      customerId={customerId}
                      onOpen={id => navigate(opportunityRoute({ id }))}
                    />
                  </CardContent>
                </Card>
                {/* QuickBooks-synced estimates/proposals (read-only mirror). */}
                <SalesDocList
                  docs={estimates}
                  kind="estimate"
                  primaryAddress={primaryAddress}
                  onOpenOpportunity={id => navigate(opportunityRoute({ id }))}
                />
              </TabsContent>

              <TabsContent value="invoices">
                <SalesDocList
                  docs={invoices}
                  kind="invoice"
                  primaryAddress={primaryAddress}
                  onOpenOpportunity={id => navigate(opportunityRoute({ id }))}
                />
              </TabsContent>

              <TabsContent value="timeline" className="space-y-4">
                <Card>
                  <CardHeader>
                    <CardTitle className="text-base">
                      Email &amp; SMS activity
                    </CardTitle>
                  </CardHeader>
                  <CardContent className="space-y-3">
                    {messages.error && (
                      <p role="alert" className="text-red-700 text-sm">
                        {messages.error.message}
                      </p>
                    )}
                    {messages.isLoading && linkedContact.data && (
                      <p className="text-sm">Loading messages…</p>
                    )}
                    {!messages.data?.length && !messages.isLoading && (
                      <p className="text-sm text-muted-foreground">
                        No synced email or SMS activity.
                      </p>
                    )}
                    <EmailThreadList
                      messages={messages.data ?? []}
                      contactName={identity.name}
                      onOpen={messageId =>
                        navigate(
                          `/contacts/communications?customerId=${customerId}&messageId=${messageId}`
                        )
                      }
                    />
                  </CardContent>
                </Card>

                <TimelineTab
                  appointments={appointments}
                  leads={leads}
                  captures={captures}
                  callLogs={callLogs}
                  rebates={rebateCalculations}
                  onNewAppointment={() => {
                    setEditingAppt(null);
                    setApptPropertyId(null);
                    setApptOpen(true);
                  }}
                  onEditAppointment={a => {
                    setEditingAppt(a as unknown as EditableAppointment);
                    setApptOpen(true);
                  }}
                />
              </TabsContent>
            </Tabs>
          </main>
        </div>
      </div>

      {/* Edit customer dialog */}
      <Dialog open={oppOpen} onOpenChange={setOppOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Add Opportunity</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <div className="space-y-1">
              <p className="text-sm font-medium">Type</p>
              <select
                value={oppType}
                onChange={e =>
                  setOppType(e.target.value as "residential" | "commercial")
                }
                className="w-full rounded-md border bg-background px-3 py-2 text-sm"
              >
                <option value="commercial">Commercial (bid)</option>
                <option value="residential">Residential</option>
              </select>
            </div>
            <div className="space-y-1">
              <p className="text-sm font-medium">Property address / project</p>
              <input
                value={oppAddress}
                onChange={e => setOppAddress(e.target.value)}
                placeholder="42 Crystal Ave, West Orange"
                className="w-full rounded-md border bg-background px-3 py-2 text-sm"
              />
              <p className="text-xs text-muted-foreground">
                {oppType === "commercial"
                  ? "Bid number and client name are added to the title automatically."
                  : "Creates a residential opportunity linked to this customer."}
              </p>
            </div>
          </div>
          <DialogFooter>
            <button
              type="button"
              onClick={() => setOppOpen(false)}
              className="rounded-md border px-3 py-1.5 text-sm"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={!oppAddress.trim() || createOpportunity.isPending}
              onClick={() =>
                createOpportunity.mutate({
                  customerId: customer.id,
                  title: oppAddress.trim(),
                  recordType: oppType,
                  isBid: oppType === "commercial",
                })
              }
              className="rounded-md bg-primary px-3 py-1.5 text-sm font-medium text-primary-foreground disabled:opacity-50"
            >
              {createOpportunity.isPending ? "Creating…" : "Create"}
            </button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Dialog open={editOpen} onOpenChange={setEditOpen}>
        <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Edit Customer</DialogTitle>
          </DialogHeader>
          <div className="grid grid-cols-2 gap-4">
            <div>
              <Label>Type</Label>
              <Select
                value={editForm.type}
                onValueChange={v =>
                  setEditForm(f => ({ ...f, type: v as typeof f.type }))
                }
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="residential">Residential</SelectItem>
                  <SelectItem value="commercial">Commercial</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label>Status</Label>
              <Select
                value={editForm.status}
                onValueChange={v =>
                  setEditForm(f => ({ ...f, status: v as typeof f.status }))
                }
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="active">Active</SelectItem>
                  <SelectItem value="inactive">Inactive</SelectItem>
                  <SelectItem value="archived">Archived</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label>First name</Label>
              <Input
                value={editForm.firstName}
                onChange={e =>
                  setEditForm(f => ({ ...f, firstName: e.target.value }))
                }
              />
            </div>
            <div>
              <Label>Last name</Label>
              <Input
                value={editForm.lastName}
                onChange={e =>
                  setEditForm(f => ({ ...f, lastName: e.target.value }))
                }
              />
            </div>
            <div className="col-span-2">
              <Label>Company name</Label>
              <Input
                value={editForm.companyName}
                onChange={e =>
                  setEditForm(f => ({ ...f, companyName: e.target.value }))
                }
              />
            </div>
            <div>
              <Label>Phone</Label>
              <Input
                value={editForm.phone}
                onChange={e =>
                  setEditForm(f => ({ ...f, phone: e.target.value }))
                }
              />
            </div>
            <div>
              <Label>Alt phone</Label>
              <Input
                value={editForm.altPhone}
                onChange={e =>
                  setEditForm(f => ({ ...f, altPhone: e.target.value }))
                }
              />
            </div>
            <div className="col-span-2">
              <Label>Email</Label>
              <Input
                type="email"
                value={editForm.email}
                onChange={e =>
                  setEditForm(f => ({ ...f, email: e.target.value }))
                }
              />
            </div>
            <div className="col-span-2">
              <Label>Notes</Label>
              <Textarea
                rows={3}
                value={editForm.notes}
                onChange={e =>
                  setEditForm(f => ({ ...f, notes: e.target.value }))
                }
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setEditOpen(false)}>
              Cancel
            </Button>
            <Button
              className="bg-[#1e3a5f] hover:bg-[#16304f]"
              disabled={updateCustomer.isPending}
              onClick={() =>
                updateCustomer.mutate({
                  id: customerId,
                  type: editForm.type,
                  status: editForm.status,
                  firstName: editForm.firstName || null,
                  lastName: editForm.lastName || null,
                  companyName: editForm.companyName || null,
                  email: editForm.email || null,
                  phone: editForm.phone || null,
                  altPhone: editForm.altPhone || null,
                  notes: editForm.notes || null,
                })
              }
            >
              {updateCustomer.isPending ? "Saving…" : "Save"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Add/edit property dialog */}
      <Dialog open={propOpen} onOpenChange={setPropOpen}>
        <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>
              {editingPropId ? "Edit Property" : "Add Property"}
            </DialogTitle>
          </DialogHeader>
          <div className="grid grid-cols-2 gap-4">
            <div>
              <Label>Label</Label>
              <Input
                placeholder="Home, Warehouse…"
                value={propForm.label}
                onChange={e =>
                  setPropForm(f => ({ ...f, label: e.target.value }))
                }
              />
            </div>
            <div>
              <Label>Type</Label>
              <Select
                value={propForm.propertyType}
                onValueChange={v =>
                  setPropForm(f => ({
                    ...f,
                    propertyType: v as typeof f.propertyType,
                  }))
                }
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="residential">Residential</SelectItem>
                  <SelectItem value="commercial">Commercial</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="col-span-2">
              <Label>Address line 1 *</Label>
              <Input
                value={propForm.addressLine1}
                onChange={e =>
                  setPropForm(f => ({ ...f, addressLine1: e.target.value }))
                }
              />
            </div>
            <div className="col-span-2">
              <Label>Address line 2</Label>
              <Input
                value={propForm.addressLine2}
                onChange={e =>
                  setPropForm(f => ({ ...f, addressLine2: e.target.value }))
                }
              />
            </div>
            <div>
              <Label>City</Label>
              <Input
                value={propForm.city}
                onChange={e =>
                  setPropForm(f => ({ ...f, city: e.target.value }))
                }
              />
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <Label>State</Label>
                <Input
                  value={propForm.state}
                  onChange={e =>
                    setPropForm(f => ({ ...f, state: e.target.value }))
                  }
                />
              </div>
              <div>
                <Label>Zip</Label>
                <Input
                  value={propForm.zip}
                  onChange={e =>
                    setPropForm(f => ({ ...f, zip: e.target.value }))
                  }
                />
              </div>
            </div>
            <div>
              <Label>Square feet</Label>
              <Input
                type="number"
                value={propForm.squareFeet}
                onChange={e =>
                  setPropForm(f => ({ ...f, squareFeet: e.target.value }))
                }
              />
            </div>
            <div>
              <Label>Existing system</Label>
              <Input
                placeholder="gas furnace, oil boiler…"
                value={propForm.existingSystem}
                onChange={e =>
                  setPropForm(f => ({ ...f, existingSystem: e.target.value }))
                }
              />
            </div>
            <div className="col-span-2 flex items-center gap-2">
              <input
                id="prop-primary"
                type="checkbox"
                checked={propForm.isPrimary}
                onChange={e =>
                  setPropForm(f => ({ ...f, isPrimary: e.target.checked }))
                }
                className="h-4 w-4"
              />
              <Label htmlFor="prop-primary">Primary property</Label>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setPropOpen(false)}>
              Cancel
            </Button>
            <Button
              className="bg-[#1e3a5f] hover:bg-[#16304f]"
              disabled={addProperty.isPending || updateProperty.isPending}
              onClick={saveProperty}
            >
              {addProperty.isPending || updateProperty.isPending
                ? "Saving…"
                : "Save Property"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <AppointmentDialog
        open={apptOpen}
        onClose={() => setApptOpen(false)}
        onSaved={() => refetch()}
        appointment={editingAppt}
        defaults={customerAppointmentDefaults(
          {
            id: customerId,
            displayName: customer.displayName,
            phone: customer.phone,
            email: customer.email,
            type: customer.type,
          },
          properties,
          apptPropertyId
        )}
      />
    </DashboardLayout>
  );
}

/** Jobs tab on the customer 360 view (Task 6). Shows property, scheduled date, technician. */
function CustomerJobsTab({
  customerId,
  properties,
}: {
  customerId: number;
  properties: Array<{
    id: number;
    label: string | null;
    addressLine1: string;
    city: string | null;
  }>;
}) {
  const [, navigate] = useLocation();
  const { toast } = useToast();
  const { data, refetch } = trpc.jobs.list.useQuery({
    customerId,
    limit: 50,
    offset: 0,
  });
  const createJob = trpc.jobs.create.useMutation({
    onSuccess: res => {
      toast({ title: `Job ${res.jobNumber} created` });
      refetch();
      navigate(jobRoute(res));
    },
    onError: e =>
      toast({
        title: "Could not create job",
        description: e.message,
        variant: "destructive",
      }),
  });
  const items = data?.items ?? [];
  const total = data?.total ?? items.length;
  const propLabel = (propertyId: number | null) => {
    if (propertyId == null) return null;
    const p = properties.find(x => x.id === propertyId);
    if (!p) return null;
    return p.label || [p.addressLine1, p.city].filter(Boolean).join(", ");
  };
  const shortDate = (d: Date | string | null | undefined) =>
    d
      ? new Date(d).toLocaleDateString("en-US", {
          month: "short",
          day: "numeric",
          year: "numeric",
        })
      : null;
  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-3">
        <CardTitle className="text-base flex items-center gap-2">
          <Briefcase className="h-4 w-4 text-[#1e3a5f]" /> Jobs ({total})
        </CardTitle>
        <div className="flex items-center gap-2">
          {total > items.length && (
            <Button size="sm" variant="ghost" onClick={() => navigate("/jobs")}>
              View all Jobs
            </Button>
          )}
          <Button
            size="sm"
            variant="outline"
            disabled={createJob.isPending}
            onClick={() =>
              createJob.mutate({
                customerId,
                title: "New job",
                priority: "normal",
              })
            }
          >
            <Plus className="h-4 w-4 mr-1" /> New Job
          </Button>
        </div>
      </CardHeader>
      <CardContent className="space-y-2">
        {items.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            No jobs for this customer yet.
          </p>
        ) : (
          items.map(({ job, assigneeName }) => {
            const meta = JOB_STATUS_META.find(m => m.value === job.status);
            const address = propLabel(job.propertyId);
            const scheduled = shortDate(job.scheduledStartAt);
            return (
              <div
                key={job.id}
                className="flex items-start justify-between gap-3 border rounded-lg p-3 text-sm cursor-pointer hover:bg-muted/50"
                onClick={() => navigate(jobRoute(job))}
              >
                <div className="min-w-0">
                  <div className="font-medium truncate">
                    <span className="font-mono text-muted-foreground mr-2">
                      {job.jobNumber}
                    </span>
                    {job.title}
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                    {address && (
                      <span className="inline-flex items-center gap-1">
                        <MapPin className="h-3.5 w-3.5" /> {address}
                      </span>
                    )}
                    {scheduled && (
                      <span className="inline-flex items-center gap-1">
                        <Calendar className="h-3.5 w-3.5" /> {scheduled}
                      </span>
                    )}
                    <span className="inline-flex items-center gap-1">
                      <UserRound className="h-3.5 w-3.5" />{" "}
                      {assigneeName ?? "Unassigned"}
                    </span>
                  </div>
                </div>
                <Badge variant="secondary" className={meta?.badge ?? ""}>
                  {meta?.label ?? job.status}
                </Badge>
              </div>
            );
          })
        )}
      </CardContent>
    </Card>
  );
}

type CustomerSummary = {
  activeJobs: number;
  openOpportunities: number;
  estimates: number;
  invoices: number;
  properties: number;
  collectedRevenue: number;
  outstandingBalance: number;
  invoicedTotal?: number;
  wonOpportunityValue?: number;
  lastActivityAt: string | null;
};

/**
 * The at-a-glance metric cards. Cards that back a record set are clickable and
 * jump to the matching tab (drill-through). Money cards are labelled by their
 * TRUE source: revenue/outstanding come from INVOICES; won-opportunity value is
 * shown separately so a $0 invoiced figure never reads as "no business".
 */
function SummaryCards({
  summary,
  customer,
  qbLabel,
  onSelectTab,
}: {
  summary: CustomerSummary;
  customer: {
    quickbooksSyncStatus: string;
    quickbooksCustomerId: string | null;
  };
  qbLabel: Record<string, string>;
  onSelectTab: (tab: string) => void;
}) {
  const cards: Array<{
    label: string;
    value: string;
    icon: ReactNode;
    hint?: string;
    tab?: string;
  }> = [
    {
      label: "Active Jobs",
      value: String(summary.activeJobs),
      icon: <Briefcase className="h-4 w-4" />,
      tab: "jobs",
    },
    {
      label: "Open Opportunities",
      value: String(summary.openOpportunities),
      icon: <Target className="h-4 w-4" />,
      tab: "opportunities",
    },
    {
      label: "Estimates",
      value: String(summary.estimates),
      icon: <FileText className="h-4 w-4" />,
      tab: "estimates",
    },
    {
      label: "Invoices",
      value: String(summary.invoices),
      icon: <Receipt className="h-4 w-4" />,
      tab: "invoices",
    },
    {
      label: "Properties",
      value: String(summary.properties),
      icon: <MapPin className="h-4 w-4" />,
      tab: "properties",
    },
    {
      label: "Collected Revenue",
      value: formatMoney(summary.collectedRevenue),
      hint: "total − balance on invoices",
      icon: <DollarSign className="h-4 w-4" />,
      tab: "invoices",
    },
    {
      label: "Outstanding (Invoices)",
      value: formatMoney(summary.outstandingBalance),
      hint: "unpaid invoice balances",
      icon: <Wallet className="h-4 w-4" />,
      tab: "invoices",
    },
    {
      label: "Won Value",
      value: formatMoney(summary.wonOpportunityValue ?? 0),
      hint: "won opportunities (pipeline)",
      icon: <Target className="h-4 w-4" />,
      tab: "opportunities",
    },
    {
      label: "QuickBooks",
      value:
        qbLabel[customer.quickbooksSyncStatus] ?? customer.quickbooksSyncStatus,
      hint: customer.quickbooksCustomerId
        ? `#${customer.quickbooksCustomerId}`
        : "Not linked",
      icon: <Building2 className="h-4 w-4" />,
    },
  ];
  return (
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
      {cards.map(c => {
        const clickable = !!c.tab;
        return (
          <Card
            key={c.label}
            className={
              clickable
                ? "cursor-pointer transition-colors hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1e3a5f]"
                : ""
            }
            role={clickable ? "button" : undefined}
            tabIndex={clickable ? 0 : undefined}
            onClick={clickable ? () => onSelectTab(c.tab!) : undefined}
            onKeyDown={
              clickable
                ? e => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      onSelectTab(c.tab!);
                    }
                  }
                : undefined
            }
          >
            <CardContent className="p-3">
              <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                {c.icon}
                <span className="truncate">{c.label}</span>
              </div>
              <div className="mt-1 text-lg font-bold text-[#1e3a5f] truncate">
                {c.value}
              </div>
              {c.hint && (
                <div className="text-[11px] text-muted-foreground truncate">
                  {c.hint}
                </div>
              )}
            </CardContent>
          </Card>
        );
      })}
    </div>
  );
}

interface TLAppt {
  id: number;
  appointmentType: string;
  scheduledAt: Date | string | null;
  preferredDate: string;
  preferredTime: string;
  durationMinutes: number | null;
  status: string;
}
interface TLLead {
  id: number;
  service: string | null;
  source: string | null;
  convertedAt: Date | string | null;
  status: string;
}
interface TLCapture {
  id: number;
  captureType: string;
  createdAt: Date | string | null;
  convertedAt: Date | string | null;
  status: string;
}
interface TLCall {
  id: number;
  direction: string | null;
  phoneNumber: string | null;
  createdAt: Date | string | null;
  duration: number | null;
  leadQuality: string | null;
}
interface TLRebate {
  id: number;
  address: string | null;
  createdAt: Date | string | null;
}

/** Timeline section: appointments, leads/captures, calls and rebate calcs for this customer. */
function TimelineTab({
  appointments,
  leads,
  captures,
  callLogs,
  rebates,
  onNewAppointment,
  onEditAppointment,
}: {
  appointments: TLAppt[];
  leads: TLLead[];
  captures: TLCapture[];
  callLogs: TLCall[];
  rebates: TLRebate[];
  onNewAppointment: () => void;
  onEditAppointment: (a: TLAppt) => void;
}) {
  const isEmpty =
    appointments.length +
      leads.length +
      captures.length +
      callLogs.length +
      rebates.length ===
    0;
  return (
    <div className="space-y-4">
      <Card>
        <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-3">
          <CardTitle className="text-base flex items-center gap-2">
            <Calendar className="h-4 w-4 text-[#1e3a5f]" /> Appointments (
            {appointments.length})
          </CardTitle>
          <Button size="sm" variant="outline" onClick={onNewAppointment}>
            <Plus className="h-4 w-4 mr-1" /> New Appointment
          </Button>
        </CardHeader>
        <CardContent className="space-y-3">
          {appointments.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              No appointments yet.
            </p>
          ) : (
            appointments.map(a => (
              <div
                key={a.id}
                className="flex items-center justify-between border rounded-lg p-3 text-sm cursor-pointer hover:bg-muted/50"
                onClick={() => onEditAppointment(a)}
              >
                <div>
                  <div className="font-medium capitalize">
                    {a.appointmentType.replace(/_/g, " ")}
                  </div>
                  <div className="text-muted-foreground">
                    {a.scheduledAt
                      ? formatDate(a.scheduledAt)
                      : `${a.preferredDate} · ${a.preferredTime} (unscheduled)`}
                    {a.durationMinutes ? ` · ${a.durationMinutes} min` : ""}
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <Badge
                    variant="secondary"
                    className={APPT_STATUS[a.status] || ""}
                  >
                    {a.status}
                  </Badge>
                  <Pencil className="h-4 w-4 text-muted-foreground" />
                </div>
              </div>
            ))
          )}
        </CardContent>
      </Card>

      {leads.length + captures.length > 0 && (
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-base flex items-center gap-2">
              <Zap className="h-4 w-4 text-amber-500" /> Leads (
              {leads.length + captures.length})
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            {leads.map(l => (
              <div
                key={`lead-${l.id}`}
                className="flex items-center justify-between border rounded-lg p-3 text-sm"
              >
                <div>
                  <div className="font-medium flex items-center gap-2">
                    <Zap className="h-3.5 w-3.5 text-amber-500" /> {l.service}{" "}
                    <span className="text-muted-foreground">
                      via {l.source}
                    </span>
                  </div>
                  <div className="text-muted-foreground">
                    Converted {formatDate(l.convertedAt)}
                  </div>
                </div>
                <Badge variant="secondary" className="capitalize">
                  {l.status}
                </Badge>
              </div>
            ))}
            {captures.map(c => (
              <div
                key={`cap-${c.id}`}
                className="flex items-center justify-between border rounded-lg p-3 text-sm"
              >
                <div>
                  <div className="font-medium">
                    {c.captureType.replace(/_/g, " ")}
                  </div>
                  <div className="text-muted-foreground">
                    Captured {formatDate(c.createdAt)} · Converted{" "}
                    {formatDate(c.convertedAt)}
                  </div>
                </div>
                <Badge variant="secondary" className="capitalize">
                  {c.status}
                </Badge>
              </div>
            ))}
          </CardContent>
        </Card>
      )}

      {callLogs.length > 0 && (
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-base flex items-center gap-2">
              <PhoneCall className="h-4 w-4 text-[#1e3a5f]" /> Calls (
              {callLogs.length})
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            {callLogs.map(cl => (
              <div
                key={cl.id}
                className="flex items-center justify-between border rounded-lg p-3 text-sm"
              >
                <div className="flex items-center gap-2">
                  <PhoneCall className="h-4 w-4 text-[#1e3a5f]" />
                  <div>
                    <div className="font-medium capitalize">
                      {cl.direction} · {cl.phoneNumber}
                    </div>
                    <div className="text-muted-foreground">
                      {formatDate(cl.createdAt)}
                      {cl.duration
                        ? ` · ${Math.round(cl.duration / 60)} min`
                        : ""}
                    </div>
                  </div>
                </div>
                {cl.leadQuality && (
                  <Badge variant="secondary" className="capitalize">
                    {cl.leadQuality}
                  </Badge>
                )}
              </div>
            ))}
          </CardContent>
        </Card>
      )}

      {rebates.length > 0 && (
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-base flex items-center gap-2">
              <Zap className="h-4 w-4 text-green-600" /> Rebate Calculations (
              {rebates.length})
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            {rebates.map(r => (
              <div key={r.id} className="border rounded-lg p-3 text-sm">
                <div className="font-medium">{formatAddress(r.address)}</div>
                <div className="text-muted-foreground">
                  {formatDate(r.createdAt)}
                </div>
              </div>
            ))}
          </CardContent>
        </Card>
      )}

      {isEmpty && (
        <p className="text-sm text-muted-foreground">
          No activity recorded for this customer yet.
        </p>
      )}
    </div>
  );
}

type ProfileSalesDoc = {
  id: number;
  docNumber: string | null;
  quickbooksId: string;
  quickbooksCustomerId: string | null;
  quickbooksParentRef?: string | null;
  status: string;
  totalAmount: string;
  balance?: string | null;
  dueDate?: Date | string | null;
  voided?: boolean;
  txnDate: Date | string | null;
  opportunityId: number | null;
  projectReference: string | null;
  opportunityTitle: string | null;
};

/** Estimates / Proposals and Invoices list on the customer 360 view. */
function SalesDocList({
  docs,
  kind,
  primaryAddress,
  onOpenOpportunity,
}: {
  docs: ProfileSalesDoc[];
  kind: "estimate" | "invoice";
  primaryAddress: string | null;
  onOpenOpportunity: (opportunityId: number) => void;
}) {
  const empty =
    kind === "estimate"
      ? "No estimates or proposals linked to this customer."
      : "No invoices synced for this customer yet.";
  return (
    <Card>
      <CardContent className="pt-6 space-y-3">
        {docs.length === 0 ? (
          <p className="text-sm text-muted-foreground">{empty}</p>
        ) : (
          docs.map(d => (
            <div
              key={d.id}
              className={`flex items-start justify-between gap-3 border rounded-lg p-3 text-sm ${d.opportunityId ? "cursor-pointer hover:bg-muted/50" : ""}`}
              onClick={() =>
                d.opportunityId && onOpenOpportunity(d.opportunityId)
              }
            >
              <div className="min-w-0">
                <div className="font-medium flex items-center gap-2">
                  {kind === "estimate" ? (
                    <FileText className="h-3.5 w-3.5 text-[#1e3a5f] shrink-0" />
                  ) : (
                    <Receipt className="h-3.5 w-3.5 text-[#1e3a5f] shrink-0" />
                  )}
                  <span className="truncate">
                    {d.docNumber ? `#${d.docNumber}` : `QBO ${d.quickbooksId}`}
                  </span>
                  {d.opportunityTitle && (
                    <span className="text-muted-foreground truncate hidden sm:inline">
                      · {d.opportunityTitle}
                    </span>
                  )}
                </div>
                <MetaLine
                  items={[
                    {
                      icon: <Calendar className="h-3.5 w-3.5" />,
                      label: formatDate(d.txnDate),
                    },
                    kind === "invoice" && d.dueDate
                      ? {
                          icon: <Clock className="h-3.5 w-3.5" />,
                          label: `Due ${formatDate(d.dueDate)}`,
                        }
                      : null,
                    d.projectReference
                      ? {
                          icon: <Tag className="h-3.5 w-3.5" />,
                          label: d.projectReference,
                        }
                      : null,
                    {
                      icon: <Hash className="h-3.5 w-3.5" />,
                      label: `QBO ${kind === "estimate" ? "Estimate" : "Invoice"} ${d.quickbooksId}`,
                    },
                    d.quickbooksCustomerId
                      ? {
                          icon: <UserRound className="h-3.5 w-3.5" />,
                          label: `QBO Customer ${d.quickbooksCustomerId}${d.quickbooksParentRef ? ` → parent ${d.quickbooksParentRef}` : ""}`,
                        }
                      : null,
                    primaryAddress
                      ? {
                          icon: <MapPin className="h-3.5 w-3.5" />,
                          label: primaryAddress,
                        }
                      : null,
                  ]}
                />
              </div>
              <div className="flex flex-col items-end gap-1 shrink-0">
                <Badge
                  variant="secondary"
                  className={DOC_STATUS[d.status] ?? ""}
                >
                  {d.status}
                </Badge>
                <span className="font-semibold">
                  {formatMoney(Number(d.totalAmount))}
                </span>
                {kind === "invoice" &&
                  d.balance != null &&
                  Number(d.balance) > 0 && (
                    <span className="text-xs text-amber-700">
                      Balance {formatMoney(Number(d.balance))}
                    </span>
                  )}
              </div>
            </div>
          ))
        )}
      </CardContent>
    </Card>
  );
}

/**
 * QuickBooks sync panel (Task 7). Live once QuickBooks is connected:
 * push/link/update a customer with merge protection, pull current QBO values,
 * and resolve duplicate-name / match conflicts inline.
 */
function QuickBooksCard({
  customer,
  customerId,
  onChange,
}: {
  customer: {
    quickbooksCustomerId: string | null;
    quickbooksSyncStatus: string;
    quickbooksSyncedAt: Date | string | null;
    quickbooksSyncError: string | null;
  };
  customerId: number;
  onChange: () => void;
}) {
  const { toast } = useToast();
  const [, navigate] = useLocation();
  const statusQ = trpc.quickbooks.getStatus.useQuery();
  const [conflict, setConflict] = useState<{
    matchedBy: string;
    candidate: {
      qbId: string;
      displayName: string;
      email?: string | null;
      phone?: string | null;
    };
  } | null>(null);

  const push = trpc.quickbooks.pushCustomer.useMutation({
    onSuccess: res => {
      if (res.outcome === "conflict") {
        setConflict({ matchedBy: res.matchedBy, candidate: res.candidate });
        toast({
          title: "Possible duplicate in QuickBooks",
          description: `Matched by ${res.matchedBy}`,
        });
      } else {
        setConflict(null);
        toast({ title: `QuickBooks: ${res.outcome}` });
        onChange();
      }
    },
    onError: e =>
      toast({
        title: "Push failed",
        description: e.message,
        variant: "destructive",
      }),
  });
  const pull = trpc.quickbooks.pullCustomer.useMutation({
    onSuccess: res => {
      const inv = res.invoices;
      let description: string | undefined;
      if (inv) {
        if (inv.error) description = `Invoices: ${inv.error}`;
        else
          description = `Invoices — created ${inv.created}, updated ${inv.updated}, unchanged ${inv.skipped}${inv.unmatched ? `, unmatched ${inv.unmatched}` : ""}`;
      }
      toast({ title: "Synced from QuickBooks", description });
      onChange();
    },
    onError: e =>
      toast({
        title: "Sync failed",
        description: e.message,
        variant: "destructive",
      }),
  });
  // The matched QuickBooks customer may already belong to another CRM customer;
  // then the fix is to merge this record into that one (Ana, Dec 9).
  const ownerQ = trpc.customers.byQuickbooksId.useQuery(
    { qbId: conflict?.candidate.qbId ?? "" },
    { enabled: Boolean(conflict?.candidate.qbId) },
  );
  const owner = ownerQ.data && ownerQ.data.id !== customerId ? ownerQ.data : null;
  const merge = trpc.customers.mergeInto.useMutation({
    onSuccess: res => {
      toast({
        title: `Merged into ${res.targetName}`,
        description: res.failed.length ? `Some records could not move: ${res.failed.join("; ")}` : undefined,
        variant: res.failed.length ? "destructive" : undefined,
      });
      navigate(`/customers/${res.targetId}`);
    },
    onError: e => toast({ title: "Merge failed", description: e.message, variant: "destructive" }),
  });

  const resolve = trpc.quickbooks.resolveConflict.useMutation({
    onSuccess: res => {
      setConflict(null);
      toast({ title: `Resolved: ${res.outcome}` });
      onChange();
    },
    onError: e =>
      toast({
        title: "Resolve failed",
        description: e.message,
        variant: "destructive",
      }),
  });

  // Admin-only customer-scoped estimate resync. Recovers estimates for THIS
  // customer that the incremental cursor never pulled (e.g. an older estimate
  // for a newly-linked customer). Refreshes the customer detail AND the
  // Opportunity Center on success so the new estimate/opportunity appears.
  const { user } = useAuth();
  const isAdmin = resolveNavRole(user) === "admin";
  const utils = trpc.useUtils();
  const resync = trpc.quickbooks.resyncCustomerFromQuickBooks.useMutation({
    onSuccess: res => {
      toast({
        title: "Resynced from QuickBooks",
        description: `Estimates — new ${res.created}, updated ${res.updated}, unchanged ${res.skipped}${res.failed ? `, failed ${res.failed}` : ""}`,
      });
      onChange(); // refetch customer detail (Estimates / Open Opportunities counts)
      utils.opportunities.list.invalidate();
      utils.opportunities.stats.invalidate();
      utils.opportunities.overview.invalidate();
    },
    onError: e =>
      toast({
        title: "Resync failed",
        description: e.message,
        variant: "destructive",
      }),
  });

  const connected = statusQ.data?.connected;
  const linked = Boolean(customer.quickbooksCustomerId);
  const busy =
    push.isPending || pull.isPending || resolve.isPending || resync.isPending;

  if (!connected) {
    return (
      <Card>
        <CardContent className="pt-6 flex items-center justify-between gap-3 text-sm">
          <span className="flex items-center gap-2 text-muted-foreground">
            <Building2 className="h-4 w-4" /> QuickBooks not connected
          </span>
          <Button
            variant="outline"
            size="sm"
            onClick={() => navigate("/settings/integrations")}
          >
            <Plug className="h-4 w-4 mr-1" /> Connect
          </Button>
        </CardContent>
      </Card>
    );
  }

  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between gap-2 pb-3">
        <CardTitle className="text-base flex items-center gap-2 text-[#1e3a5f]">
          <Building2 className="h-4 w-4" /> QuickBooks
        </CardTitle>
        {linked ? (
          <Badge className="bg-green-100 text-green-700">
            <CheckCircle2 className="h-3 w-3 mr-1" /> Linked ·{" "}
            {customer.quickbooksCustomerId}
          </Badge>
        ) : (
          <Badge variant="secondary" className="text-muted-foreground">
            Not linked
          </Badge>
        )}
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        {linked && (
          <div className="text-muted-foreground">
            Last sync: {formatDate(customer.quickbooksSyncedAt)}
          </div>
        )}
        {customer.quickbooksSyncStatus === "error" &&
          customer.quickbooksSyncError && (
            <div className="flex items-start gap-2 text-red-600">
              <XCircle className="h-4 w-4 mt-0.5 shrink-0" />
              {customer.quickbooksSyncError}
            </div>
          )}

        {conflict ? (
          <div className="rounded-md border border-amber-200 bg-amber-50 p-3 space-y-2">
            <div className="font-medium text-amber-800">
              Matched an existing QuickBooks customer (by {conflict.matchedBy})
            </div>
            <div className="text-amber-900">
              {formatDisplayName(conflict.candidate.displayName)}
              {conflict.candidate.email && (
                <span className="text-muted-foreground">
                  {" "}
                  · {conflict.candidate.email}
                </span>
              )}
              {conflict.candidate.phone && (
                <span className="text-muted-foreground">
                  {" "}
                  · {conflict.candidate.phone}
                </span>
              )}
            </div>
            {owner && (
              <div className="rounded border border-amber-300 bg-white p-2 text-amber-900 space-y-2">
                <div>
                  This QuickBooks customer is already linked to{" "}
                  <b>{formatDisplayName(owner.displayName)}</b> in the CRM. Merge this record into it: emails,
                  calls, tasks and opportunities move over, this person stays on as a contact there, and this
                  duplicate is archived.
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" onClick={() => merge.mutate({ sourceId: customerId, targetId: owner.id })} disabled={merge.isPending}>
                    {merge.isPending ? <Loader2 className="h-4 w-4 mr-1 animate-spin" /> : <Link2 className="h-4 w-4 mr-1" />}
                    Merge into {formatDisplayName(owner.displayName)}
                  </Button>
                  <Button size="sm" variant="outline" onClick={() => navigate(`/customers/${owner.id}`)}>
                    Open {formatDisplayName(owner.displayName)}
                  </Button>
                </div>
              </div>
            )}
            <div className="flex flex-wrap gap-2 pt-1">
              {!owner && (
              <Button
                size="sm"
                onClick={() =>
                  resolve.mutate({ customerId, resolution: "link" })
                }
                disabled={busy}
              >
                <Link2 className="h-4 w-4 mr-1" /> Link to existing
              </Button>
              )}
              {!owner && (
              <Button
                size="sm"
                variant="outline"
                onClick={() =>
                  resolve.mutate({ customerId, resolution: "update" })
                }
                disabled={busy}
              >
                Update existing
              </Button>
              )}
              <Button
                size="sm"
                variant="outline"
                onClick={() => resolve.mutate({ customerId, resolution: "create" })}
                disabled={busy}
              >
                Create new in QuickBooks
              </Button>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  resolve.mutate({ customerId, resolution: "skip" });
                  setConflict(null);
                }}
                disabled={busy}
              >
                Skip
              </Button>
            </div>
          </div>
        ) : (
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              onClick={() => push.mutate({ customerId })}
              disabled={busy}
            >
              {push.isPending ? (
                <Loader2 className="h-4 w-4 mr-1 animate-spin" />
              ) : (
                <RefreshCw className="h-4 w-4 mr-1" />
              )}
              {linked ? "Update QuickBooks" : "Sync to QuickBooks"}
            </Button>
            {linked && (
              <Button
                size="sm"
                variant="outline"
                onClick={() => pull.mutate({ customerId })}
                disabled={busy}
              >
                {pull.isPending ? (
                  <Loader2 className="h-4 w-4 mr-1 animate-spin" />
                ) : null}{" "}
                Sync from QuickBooks
              </Button>
            )}
            {linked && isAdmin && (
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() => {
                  if (
                    window.confirm(
                      "Resync this customer's estimates from QuickBooks?\n\nThis imports any estimates for THIS customer only (including ones the automatic sync may have missed). It won't change other customers or the global sync, and re-running it never creates duplicates."
                    )
                  ) {
                    resync.mutate({ customerId, confirm: true });
                  }
                }}
              >
                {resync.isPending ? (
                  <Loader2 className="h-4 w-4 mr-1 animate-spin" />
                ) : (
                  <DownloadCloud className="h-4 w-4 mr-1" />
                )}{" "}
                Resync this customer
              </Button>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}


/** Notes on a contact, editable in place (setters add call notes here). */
function ContactNotesCard({ initial, saving, onSave }: { initial: string; saving: boolean; onSave: (notes: string) => void }) {
  const [notes, setNotes] = useState(initial);
  return (
    <Card>
      <CardHeader className="pb-2"><CardTitle className="text-base">Notes</CardTitle></CardHeader>
      <CardContent className="space-y-2">
        <Textarea
          value={notes}
          onChange={e => setNotes(e.target.value)}
          placeholder="Call notes, who you spoke to, what's next, and where you found any detail you added."
          rows={4}
        />
        <Button size="sm" onClick={() => onSave(notes)} disabled={saving || notes === initial}>
          {saving ? "Saving…" : "Save notes"}
        </Button>
      </CardContent>
    </Card>
  );
}
