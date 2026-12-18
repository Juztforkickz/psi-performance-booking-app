import { Ionicons } from '@expo/vector-icons';
import { useEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Field, FormInput, PrimaryButton } from '@/components/ui';
import { colors } from '@/constants/brand';
import { getSupabaseClient } from '@/lib/supabase';

export type XeroDirectoryContact = {
  id: string;
  name: string;
  email: string;
  mobile: string;
  invoiceNumber?: string;
  vehicle?: { registration: string; year: string; make: string; model: string };
};
type DirectoryResponse = { contact?: XeroDirectoryContact; contacts?: XeroDirectoryContact[]; invoiceContactId?: string; hasMore?: boolean; error?: string };

const errorMessages: Record<string, string> = {
  inspect_invoice_first: 'Inspect this invoice in Xero first, then reopen customer search.',
  xero_contact_invoice_mismatch: 'That customer belongs to a different invoice.',
  owner_aal2_required: 'Reopen owner security before searching Xero.',
  xero_directory_permission_required: 'The connected Xero account needs contact and invoice reading access.',
  xero_reauthorisation_required: 'Reconnect Xero, then try again.',
  xero_rate_limited_retry_later: 'Xero is limiting requests. Try again shortly.',
  xero_contact_unavailable: 'That Xero contact is no longer available.',
};

export function StaffXeroDirectory({ queueId, disabled, onContact, onBusyChange }: {
  queueId: string; disabled: boolean; onContact: (contact: XeroDirectoryContact) => void; onBusyChange: (busy: boolean) => void;
}) {
  const [query, setQuery] = useState('');
  const [searched, setSearched] = useState('');
  const [results, setResults] = useState<XeroDirectoryContact[]>([]);
  const [ownerContact, setOwnerContact] = useState('');
  const [page, setPage] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const active = useRef(true);
  const pending = useRef(false);
  useEffect(() => {
    active.current = true;
    return () => { active.current = false; onBusyChange(false); };
  }, [onBusyChange]);

  const request = async (body: { action: 'search' | 'invoice_contact'; search?: string; page?: number; contactId?: string }) => {
    if (disabled || pending.current) return null;
    pending.current = true;
    setBusy(true);
    onBusyChange(true);
    setError('');
    try {
      const response = await getSupabaseClient().functions.invoke<DirectoryResponse>('xero-workshop-directory', { body: { queueId, ...body } });
      if (response.error) {
        const context = (response.error as { context?: Response }).context;
        const payload = await context?.json().catch(() => null) as { error?: string } | undefined;
        throw new Error(payload?.error ?? 'xero_directory_unavailable');
      }
      if (!response.data || response.data.error) throw new Error(response.data?.error ?? 'xero_directory_unavailable');
      return active.current ? response.data : null;
    } catch (issue) {
      if (active.current) setError(errorMessages[issue instanceof Error ? issue.message : ''] ?? 'Xero search could not finish. Try again or choose a saved PSI workshop customer.');
      return null;
    } finally {
      pending.current = false;
      if (active.current) { setBusy(false); onBusyChange(false); }
    }
  };

  const search = async (next: number) => {
    const term = query.trim();
    if (term.length < 2 || pending.current) return;
    const response = await request({ action: 'search', search: term, page: next });
    if (!response) return;
    setSearched(term);
    setOwnerContact(response.invoiceContactId ?? '');
    setHasMore(Boolean(response.hasMore));
    setPage(next);
    setResults(previous => {
      const merged = new Map((next === 1 ? [] : previous).map(contact => [contact.id, contact]));
      for (const contact of response.contacts ?? []) merged.set(contact.id, contact);
      return [...merged.values()].sort((a, b) => Number(b.id === response.invoiceContactId) - Number(a.id === response.invoiceContactId));
    });
  };

  const selectContact = async (contactId?: string) => {
    const response = await request({ action: 'invoice_contact', ...(contactId ? { contactId } : {}) });
    if (response?.contact) onContact(response.contact);
  };
  const showingResults = searched === query.trim() && page > 0;
  return <View style={styles.panel}>
    <PrimaryButton disabled={disabled || busy} label="Use the Xero contact on this invoice" variant="outline" onPress={() => void selectContact()} />
    <Field label="Search Xero">
      <FormInput value={query} autoCapitalize="none" autoCorrect={false} maxLength={80}
        editable={!disabled && !busy} placeholder="Name, email or invoice number" returnKeyType="search"
        onSubmitEditing={() => void search(1)} onChangeText={setQuery} />
    </Field>
    <PrimaryButton disabled={disabled || busy || query.trim().length < 2} loading={busy} label="Search Xero" onPress={() => void search(1)} />
    {showingResults ? results.map(contact => {
      const belongs = contact.id === ownerContact;
      return <Pressable key={contact.id} accessibilityRole="button" accessibilityState={{ disabled: !belongs || disabled || busy }}
        disabled={!belongs || disabled || busy} style={styles.result} onPress={() => void selectContact(contact.id)}>
        <Ionicons name={belongs ? 'person-add-outline' : 'person-outline'} color={belongs ? colors.accent : colors.muted} size={21} />
        <View style={styles.detail}>
          <Text style={styles.name}>{contact.name}</Text>
          <Text style={styles.copy}>{[contact.email || contact.mobile, contact.invoiceNumber, belongs ? 'This invoice’s customer' : 'Different Xero contact'].filter(Boolean).join(' · ')}</Text>
        </View>
        {belongs ? <Ionicons name="chevron-forward" color={colors.accent} size={18} /> : null}
      </Pressable>;
    }) : null}
    {showingResults && !results.length ? <Text style={styles.copy}>No Xero contacts or invoices match this search.</Text> : null}
    {showingResults && hasMore ? <PrimaryButton disabled={busy || disabled} label="More Xero results" variant="outline" onPress={() => void search(page + 1)} /> : null}
    {error ? <Text accessibilityRole="alert" style={styles.problem}>{error}</Text> : null}
  </View>;
}

const styles = StyleSheet.create({
  panel: { gap: 10 },
  result: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 52, padding: 10,
    borderColor: colors.line, borderWidth: 1, borderRadius: 10, backgroundColor: colors.panel },
  detail: { flex: 1, minWidth: 0 },
  name: { color: colors.white, fontWeight: '700', fontSize: 14 },
  copy: { color: colors.muted, fontSize: 13, lineHeight: 18 },
  problem: { color: colors.danger, fontSize: 13, lineHeight: 18 },
});
