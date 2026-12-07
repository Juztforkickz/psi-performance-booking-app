export type Database = {
  __InternalSupabase: {
    PostgrestVersion: '14.15';
  };
  public: {
    Tables: {
      account_deletion_requests: {
        Row: {
          completed_at: string | null;
          requested_at: string;
          staff_note: string | null;
          status: 'completed' | 'in_review' | 'requested';
          updated_at: string;
          user_id: string;
        };
        Insert: {
          completed_at?: string | null;
          requested_at?: string;
          staff_note?: string | null;
          status?: 'completed' | 'in_review' | 'requested';
          updated_at?: string;
          user_id: string;
        };
        Update: {
          completed_at?: string | null;
          staff_note?: string | null;
          status?: 'completed' | 'in_review' | 'requested';
          updated_at?: string;
        };
        Relationships: [];
      };
      audit_events: {
        Row: {
          action: 'delete' | 'insert' | 'update';
          actor_kind: 'customer' | 'staff' | 'system';
          actor_user_id: string | null;
          customer_id: string | null;
          id: number;
          occurred_at: string;
          record_id: string;
          table_name: string;
        };
        Insert: Record<never, never>;
        Update: Record<never, never>;
        Relationships: [];
      };
      ask_psi_attachments: {
        Row: {
          bucket_id: 'ask-psi-media';
          created_at: string;
          created_by: string;
          file_size_bytes: number;
          height: number | null;
          id: string;
          message_id: string;
          mime_type: 'image/jpeg' | 'image/png' | 'image/webp';
          object_path: string;
          width: number | null;
        };
        Insert: {
          bucket_id?: 'ask-psi-media';
          created_at?: string;
          created_by: string;
          file_size_bytes: number;
          height?: number | null;
          id?: string;
          message_id: string;
          mime_type: 'image/jpeg' | 'image/png' | 'image/webp';
          object_path: string;
          width?: number | null;
        };
        Update: Record<never, never>;
        Relationships: [];
      };
      ask_psi_conversations: {
        Row: {
          assigned_staff_id: string | null;
          booking_request_id: string | null;
          closed_at: string | null;
          created_at: string;
          created_by: string;
          customer_id: string;
          customer_last_read_at: string | null;
          id: string;
          last_message_at: string;
          staff_last_read_at: string | null;
          status: 'awaiting_customer' | 'awaiting_psi' | 'closed' | 'open';
          topic: 'booking' | 'dyno' | 'other' | 'performance_build' | 'records' | 'sell_my_car' | 'service' | 'vehicle_fault';
          updated_at: string;
          vehicle_id: string | null;
        };
        Insert: {
          assigned_staff_id?: string | null;
          booking_request_id?: string | null;
          closed_at?: string | null;
          created_at?: string;
          created_by: string;
          customer_id: string;
          customer_last_read_at?: string | null;
          id?: string;
          last_message_at?: string;
          staff_last_read_at?: string | null;
          status?: 'awaiting_customer' | 'awaiting_psi' | 'closed' | 'open';
          topic: 'booking' | 'dyno' | 'other' | 'performance_build' | 'records' | 'sell_my_car' | 'service' | 'vehicle_fault';
          updated_at?: string;
          vehicle_id?: string | null;
        };
        Update: {
          assigned_staff_id?: string | null;
          closed_at?: string | null;
          status?: 'awaiting_customer' | 'awaiting_psi' | 'closed' | 'open';
          updated_at?: string;
        };
        Relationships: [];
      };
      ask_psi_email_jobs: {
        Row: {
          attempt_count: number;
          available_at: string;
          completed_at: string | null;
          conversation_id: string;
          created_at: string;
          id: string;
          last_attempt_at: string | null;
          last_error_code: string | null;
          message_id: string;
          provider: 'microsoft_365';
          provider_reference: string | null;
          recipient_user_id: string;
          status: 'blocked_configuration' | 'cancelled' | 'failed' | 'pending' | 'processing' | 'succeeded';
          updated_at: string;
        };
        Insert: Record<never, never>;
        Update: Record<never, never>;
        Relationships: [];
      };
      ask_psi_messages: {
        Row: {
          body: string | null;
          client_nonce: string | null;
          conversation_id: string;
          created_at: string;
          id: string;
          message_kind: 'photo' | 'system' | 'text';
          recipient_read_at: string | null;
          sender_kind: 'assistant' | 'customer' | 'staff' | 'system';
          sender_user_id: string | null;
        };
        Insert: {
          body?: string | null;
          client_nonce?: string | null;
          conversation_id: string;
          created_at?: string;
          id?: string;
          message_kind?: 'photo' | 'system' | 'text';
          sender_kind: 'assistant' | 'customer' | 'staff' | 'system';
          sender_user_id?: string | null;
        };
        Update: Record<never, never>;
        Relationships: [];
      };
      booking_integration_jobs: {
        Row: {
          attempt_count: number;
          available_at: string;
          booking_request_id: string;
          completed_at: string | null;
          created_at: string;
          customer_id: string;
          dedupe_key: string;
          id: string;
          job_kind: 'notify_customer_booking_confirmed' | 'notify_customer_cancelled' | 'notify_customer_date_approved' | 'notify_customer_date_proposed' | 'notify_customer_request_received' | 'notify_customer_service_due' | 'notify_psi_booking_confirmed' | 'notify_psi_request_received' | 'sync_google_calendar_confirmed' | 'sync_google_calendar_cancelled';
          last_attempt_at: string | null;
          last_error_code: string | null;
          provider_reference: string | null;
          service_completion_id: string | null;
          service_due_on: string | null;
          service_interval_months: 6 | 12 | null;
          status: 'blocked_configuration' | 'cancelled' | 'failed' | 'pending' | 'processing' | 'succeeded';
          updated_at: string;
        };
        Insert: Record<never, never>;
        Update: Record<never, never>;
        Relationships: [];
      };
      booking_payment_attempts: {
        Row: {
          amount_cents: number;
          bank_reference: string | null;
          booking_request_id: string;
          created_at: string;
          currency: 'AUD';
          customer_id: string;
          expires_at: string | null;
          id: string;
          paid_at: string | null;
          payment_method: 'bank_transfer' | 'stripe';
          provider: 'manual_bank_transfer' | 'stripe';
          provider_checkout_id: string | null;
          provider_checkout_url: string | null;
          provider_payment_id: string | null;
          provider_receipt_url: string | null;
          state: 'awaiting_payment' | 'bank_transfer_pending' | 'cancelled' | 'creating' | 'expired' | 'failed' | 'paid' | 'processing';
          updated_at: string;
        };
        Insert: Record<never, never>;
        Update: Record<never, never>;
        Relationships: [];
      };
      booking_payment_events: {
        Row: {
          amount_cents: number | null;
          booking_request_id: string;
          created_at: string;
          currency: 'AUD' | null;
          customer_id: string;
          event_type: 'bank_transfer_verified' | 'checkout_expired' | 'payment_failed' | 'payment_succeeded';
          id: string;
          payload_hash: string | null;
          payment_attempt_id: string;
          provider: 'manual_bank_transfer' | 'stripe';
          provider_event_id: string;
        };
        Insert: Record<never, never>;
        Update: Record<never, never>;
        Relationships: [];
      };
      booking_requests: {
        Row: {
          archived_at: string | null;
          approved_date: string | null;
          booking_type: 'dyno' | 'service' | 'diagnostics';
          client_request_id: string;
          created_at: string;
          created_by: string;
          currency: 'AUD';
          customer_id: string;
          deposit_amount_cents: number | null;
          id: string;
          preferred_date: string | null;
          request_context: Record<string, unknown>;
          request_notes: string | null;
          reviewed_at: string | null;
          reviewed_by: string | null;
          staff_note: string | null;
          state: 'cancelled' | 'completed' | 'confirmed' | 'date_approved' | 'date_proposed' | 'pending_staff_review';
          updated_at: string;
          vehicle_id: string;
        };
        Insert: {
          archived_at?: string | null;
          approved_date?: string | null;
          booking_type: 'dyno' | 'service' | 'diagnostics';
          client_request_id?: string;
          created_at?: string;
          created_by: string;
          currency?: 'AUD';
          customer_id: string;
          deposit_amount_cents?: number | null;
          id?: string;
          preferred_date?: string | null;
          request_context?: Record<string, unknown>;
          request_notes?: string | null;
          reviewed_at?: string | null;
          reviewed_by?: string | null;
          staff_note?: string | null;
          state?: 'cancelled' | 'completed' | 'confirmed' | 'date_approved' | 'date_proposed' | 'pending_staff_review';
          updated_at?: string;
          vehicle_id: string;
        };
        Update: {
          archived_at?: string | null;
          approved_date?: string | null;
          deposit_amount_cents?: number | null;
          preferred_date?: string | null;
          reviewed_at?: string | null;
          reviewed_by?: string | null;
          staff_note?: string | null;
          state?: 'cancelled' | 'completed' | 'confirmed' | 'date_approved' | 'date_proposed' | 'pending_staff_review';
          updated_at?: string;
        };
        Relationships: [];
      };
      historical_import_requests: {
        Row: {
          amount_cents: 19900;
          assigned_to: string | null;
          checkout_attempt: number;
          checkout_expires_at: string | null;
          completed_at: string | null;
          consent_at: string;
          created_at: string;
          currency: 'AUD';
          customer_id: string;
          id: string;
          imported_item_count: number;
          paid_at: string | null;
          payment_status: 'awaiting_payment' | 'creating' | 'expired' | 'failed' | 'paid' | 'refunded';
          previous_details: string | null;
          provider: 'stripe';
          provider_checkout_id: string | null;
          provider_checkout_url: string | null;
          provider_event_id: string | null;
          provider_payment_id: string | null;
          staff_note: string | null;
          status: 'awaiting_payment' | 'cancelled' | 'completed' | 'in_progress' | 'needs_information' | 'paid';
          updated_at: string;
          vehicle_id: string;
        };
        Insert: Record<never, never>;
        Update: Record<never, never>;
        Relationships: [];
      };
      car_sale_email_jobs: {
        Row: {
          attempt_count: number;
          available_at: string;
          completed_at: string | null;
          created_at: string;
          id: string;
          last_attempt_at: string | null;
          last_error_code: string | null;
          listing_id: string;
          provider_reference: string | null;
          recipient_user_id: string;
          status: 'blocked_configuration' | 'cancelled' | 'failed' | 'pending' | 'processing' | 'succeeded';
          updated_at: string;
        };
        Insert: Record<never, never>;
        Update: Record<never, never>;
        Relationships: [];
      };
      customer_car_listing_media: {
        Row: {
          id: string; listing_id: string; object_path: string; filename: string; mime_type: string;
          kind: 'photo' | 'video' | 'file'; size_bytes: number; sha256: string;
          state: 'pending' | 'ready' | 'removed'; is_cover: boolean; created_by: string; created_at: string; updated_at: string;
        };
        Insert: Record<never, never>;
        Update: Record<never, never>;
        Relationships: [];
      };
      customer_car_listings: {
        Row: {
          asking_price_cents: number;
          created_at: string;
          created_by: string;
          highlights: string[];
          id: string;
          kilometres: number;
          published_at: string | null;
          registration: string;
          status: 'draft' | 'published' | 'sold' | 'under_offer' | 'withdrawn';
          summary: string;
          title: string;
          transmission: string;
          updated_at: string;
        };
        Insert: {
          asking_price_cents: number;
          created_at?: string;
          created_by: string;
          highlights: string[];
          id?: string;
          kilometres: number;
          published_at?: string | null;
          registration: string;
          status?: 'draft' | 'published' | 'sold' | 'under_offer' | 'withdrawn';
          summary: string;
          title: string;
          transmission: string;
          updated_at?: string;
        };
        Update: {
          asking_price_cents?: number;
          highlights?: string[];
          kilometres?: number;
          published_at?: string | null;
          registration?: string;
          status?: 'draft' | 'published' | 'sold' | 'under_offer' | 'withdrawn';
          summary?: string;
          title?: string;
          transmission?: string;
          updated_at?: string;
        };
        Relationships: [];
      };
      booking_portal_holding: {
        Row: {
          booking_request_id: string;
          queued_at: string;
          source: 'cancelled' | 'owner_removed';
          queued_by: string | null;
        };
        Insert: {
          booking_request_id: string;
          queued_at?: string;
          source: 'cancelled' | 'owner_removed';
          queued_by?: string | null;
        };
        Update: Record<never, never>;
        Relationships: [];
      };
      customer_profiles: {
        Row: {
          account_state: string;
          created_at: string;
          email: string;
          first_name: string | null;
          last_name: string | null;
          mobile: string | null;
          profile_photo_mime_type: string | null;
          profile_photo_object_path: string | null;
          profile_photo_updated_at: string | null;
          updated_at: string;
          user_id: string;
        };
        Insert: {
          account_state?: string;
          created_at?: string;
          email: string;
          first_name?: string | null;
          last_name?: string | null;
          mobile?: string | null;
          profile_photo_mime_type?: string | null;
          profile_photo_object_path?: string | null;
          profile_photo_updated_at?: string | null;
          updated_at?: string;
          user_id: string;
        };
        Update: {
          account_state?: string;
          email?: string;
          first_name?: string | null;
          last_name?: string | null;
          mobile?: string | null;
          profile_photo_mime_type?: string | null;
          profile_photo_object_path?: string | null;
          profile_photo_updated_at?: string | null;
          updated_at?: string;
        };
        Relationships: [];
      };
      workshop_contacts: {
        Row: {
          claimed_at: string | null;
          claimed_by: string | null;
          claimed_customer_id: string | null;
          created_at: string;
          created_by: string;
          display_name: string;
          email: string | null;
          id: string;
          mobile: string | null;
          status: 'active' | 'archived' | 'claimed';
          updated_at: string;
        };
        Insert: {
          claimed_at?: string | null;
          claimed_by?: string | null;
          claimed_customer_id?: string | null;
          created_at?: string;
          created_by: string;
          display_name: string;
          email?: string | null;
          id?: string;
          mobile?: string | null;
          status?: 'active' | 'archived' | 'claimed';
          updated_at?: string;
        };
        Update: {
          claimed_at?: string | null;
          claimed_by?: string | null;
          claimed_customer_id?: string | null;
          display_name?: string;
          email?: string | null;
          mobile?: string | null;
          status?: 'active' | 'archived' | 'claimed';
          updated_at?: string;
        };
        Relationships: [];
      };
      workshop_vehicles: {
        Row: {
          claimed_vehicle_id: string | null;
          created_at: string;
          created_by: string;
          id: string;
          make: string;
          model: string;
          registration: string;
          status: 'active' | 'archived' | 'claimed';
          updated_at: string;
          vin_last_four: string | null;
          workshop_contact_id: string;
          year: number;
        };
        Insert: {
          claimed_vehicle_id?: string | null;
          created_at?: string;
          created_by: string;
          id?: string;
          make: string;
          model: string;
          registration: string;
          status?: 'active' | 'archived' | 'claimed';
          updated_at?: string;
          vin_last_four?: string | null;
          workshop_contact_id: string;
          year: number;
        };
        Update: {
          claimed_vehicle_id?: string | null;
          make?: string;
          model?: string;
          registration?: string;
          status?: 'active' | 'archived' | 'claimed';
          updated_at?: string;
          vin_last_four?: string | null;
          year?: number;
        };
        Relationships: [];
      };
      customer_invitations: {
        Row: {
          accepted_at: string | null;
          auth_user_id: string;
          email: string;
          email_delivery_status: 'not_sent' | 'sent' | 'failed';
          email_last_error_code: string | null;
          email_provider_reference: string | null;
          email_sent_at: string | null;
          id: string;
          invited_at: string;
          invited_by: string;
          status: 'pending_profile' | 'profile_complete';
          updated_at: string;
          workshop_contact_id: string | null;
        };
        Insert: {
          accepted_at?: string | null;
          auth_user_id: string;
          email: string;
          email_delivery_status?: 'not_sent' | 'sent' | 'failed';
          email_last_error_code?: string | null;
          email_provider_reference?: string | null;
          email_sent_at?: string | null;
          id?: string;
          invited_at?: string;
          invited_by: string;
          status?: 'pending_profile' | 'profile_complete';
          updated_at?: string;
          workshop_contact_id?: string | null;
        };
        Update: {
          accepted_at?: string | null;
          auth_user_id?: string;
          email?: string;
          email_delivery_status?: 'not_sent' | 'sent' | 'failed';
          email_last_error_code?: string | null;
          email_provider_reference?: string | null;
          email_sent_at?: string | null;
          invited_at?: string;
          invited_by?: string;
          status?: 'pending_profile' | 'profile_complete';
          updated_at?: string;
          workshop_contact_id?: string | null;
        };
        Relationships: [];
      };
      customer_vehicles: {
        Row: {
          archived_at: string | null;
          created_at: string;
          created_by: string;
          customer_id: string;
          id: string;
          is_primary: boolean;
          make: string;
          model: string;
          nickname: string | null;
          odometer_km: number | null;
          registration: string;
          updated_at: string;
          vin_last_four: string | null;
          year: number;
        };
        Insert: {
          archived_at?: string | null;
          created_at?: string;
          created_by: string;
          customer_id: string;
          id?: string;
          is_primary?: boolean;
          make: string;
          model: string;
          nickname?: string | null;
          odometer_km?: number | null;
          registration: string;
          updated_at?: string;
          vin_last_four?: string | null;
          year: number;
        };
        Update: {
          archived_at?: string | null;
          is_primary?: boolean;
          make?: string;
          model?: string;
          nickname?: string | null;
          odometer_km?: number | null;
          registration?: string;
          updated_at?: string;
          vin_last_four?: string | null;
          year?: number;
        };
        Relationships: [
          {
            foreignKeyName: 'customer_vehicles_customer_id_fkey';
            columns: ['customer_id'];
            isOneToOne: false;
            referencedRelation: 'customer_profiles';
            referencedColumns: ['user_id'];
          },
        ];
      };
      dyno_records: {
        Row: {
          archived_at: string | null;
          created_at: string;
          created_by: string;
          customer_id: string;
          fuel: string | null;
          id: string;
          notes: string | null;
          power_kw_at_hubs: number;
          record_source: 'customer_entry' | 'psi_verified';
          tested_at: string;
          torque_nm_at_hubs: number | null;
          updated_at: string;
          vehicle_id: string;
        };
        Insert: {
          archived_at?: string | null;
          created_at?: string;
          created_by: string;
          customer_id: string;
          fuel?: string | null;
          id?: string;
          notes?: string | null;
          power_kw_at_hubs: number;
          record_source: 'customer_entry' | 'psi_verified';
          tested_at: string;
          torque_nm_at_hubs?: number | null;
          updated_at?: string;
          vehicle_id: string;
        };
        Update: {
          archived_at?: string | null;
          fuel?: string | null;
          notes?: string | null;
          power_kw_at_hubs?: number;
          tested_at?: string;
          torque_nm_at_hubs?: number | null;
          updated_at?: string;
        };
        Relationships: [];
      };
      invoices: {
        Row: {
          amount_cents: number | null;
          archived_at: string | null;
          created_at: string;
          created_by: string;
          currency: 'AUD';
          customer_id: string;
          id: string;
          invoice_date: string;
          invoice_number: string;
          odometer_km: number | null;
          odometer_recorded_on: string | null;
          record_source: 'customer_entry' | 'psi_record';
          summary: string;
          updated_at: string;
          vehicle_id: string;
        };
        Insert: {
          amount_cents?: number | null;
          archived_at?: string | null;
          created_at?: string;
          created_by: string;
          currency?: 'AUD';
          customer_id: string;
          id?: string;
          invoice_date: string;
          invoice_number: string;
          odometer_km?: number | null;
          odometer_recorded_on?: string | null;
          record_source: 'customer_entry' | 'psi_record';
          summary: string;
          updated_at?: string;
          vehicle_id: string;
        };
        Update: {
          amount_cents?: number | null;
          archived_at?: string | null;
          currency?: 'AUD';
          invoice_date?: string;
          invoice_number?: string;
          odometer_km?: number | null;
          odometer_recorded_on?: string | null;
          record_source?: 'customer_entry' | 'psi_record';
          summary?: string;
          updated_at?: string;
        };
        Relationships: [];
      };
      notification_events: {
        Row: {
          ask_psi_conversation_id: string | null;
          body: string;
          booking_request_id: string | null;
          car_sale_listing_id: string | null;
          created_at: string;
          deep_link: '/booking' | '/bookings' | '/customer-cars-for-sale' | '/events' | '/history-import' | '/messages' | '/performance-plus' | '/staff';
          id: string;
          kind: 'booking_cancelled' | 'booking_completed' | 'booking_confirmed' | 'booking_date_approved' | 'booking_date_proposed' | 'booking_request_received' | 'car_sale_published' | 'customer_message_received' | 'historical_import_completed' | 'historical_import_needs_information' | 'historical_import_received' | 'new_booking_request' | 'performance_subscription_started' | 'performance_trial_ended' | 'psi_event_cancelled' | 'psi_event_published' | 'psi_event_updated' | 'service_reminder' | 'staff_message_received' | 'xero_invoice_review';
          psi_event_id: string | null;
          read_at: string | null;
          recipient_user_id: string;
          source_event_key: string;
          title: string;
        };
        Insert: Record<never, never>;
        Update: { read_at?: string | null };
        Relationships: [];
      };
      notification_preferences: {
        Row: {
          booking_reminders_enabled: boolean;
          booking_updates_enabled: boolean;
          car_sale_alerts_enabled: boolean;
          car_sale_emails_enabled: boolean;
          created_at: string;
          event_alerts_enabled: boolean;
          message_alerts_enabled: boolean;
          message_email_fallback_enabled: boolean;
          sound_enabled: boolean;
          updated_at: string;
          user_id: string;
          workshop_alerts_enabled: boolean;
        };
        Insert: {
          booking_reminders_enabled?: boolean;
          booking_updates_enabled?: boolean;
          car_sale_alerts_enabled?: boolean;
          car_sale_emails_enabled?: boolean;
          event_alerts_enabled?: boolean;
          message_alerts_enabled?: boolean;
          message_email_fallback_enabled?: boolean;
          sound_enabled?: boolean;
          updated_at?: string;
          user_id: string;
          workshop_alerts_enabled?: boolean;
        };
        Update: {
          booking_reminders_enabled?: boolean;
          booking_updates_enabled?: boolean;
          car_sale_alerts_enabled?: boolean;
          car_sale_emails_enabled?: boolean;
          event_alerts_enabled?: boolean;
          message_alerts_enabled?: boolean;
          message_email_fallback_enabled?: boolean;
          sound_enabled?: boolean;
          updated_at?: string;
          workshop_alerts_enabled?: boolean;
        };
        Relationships: [];
      };
      push_devices: {
        Row: {
          created_at: string;
          enabled: boolean;
          expo_push_token: string;
          id: string;
          last_seen_at: string;
          notification_sound: string | null;
          platform: 'android' | 'ios';
          updated_at: string;
          user_id: string;
        };
        Insert: {
          enabled?: boolean;
          expo_push_token: string;
          id?: string;
          last_seen_at?: string;
          notification_sound?: string | null;
          platform: 'android' | 'ios';
          updated_at?: string;
          user_id: string;
        };
        Update: { enabled?: boolean; last_seen_at?: string; notification_sound?: string | null; updated_at?: string };
        Relationships: [];
      };
      psi_events: {
        Row: {
          created_at: string;
          created_by: string;
          description: string | null;
          ends_at: string | null;
          id: string;
          location: string | null;
          published_at: string | null;
          reminder_minutes_before: number;
          starts_at: string;
          status: 'cancelled' | 'draft' | 'published';
          title: string;
          updated_at: string;
        };
        Insert: {
          created_by: string;
          description?: string | null;
          ends_at?: string | null;
          id?: string;
          location?: string | null;
          published_at?: string | null;
          reminder_minutes_before?: number;
          starts_at: string;
          status?: 'cancelled' | 'draft' | 'published';
          title: string;
        };
        Update: {
          description?: string | null;
          ends_at?: string | null;
          location?: string | null;
          published_at?: string | null;
          reminder_minutes_before?: number;
          starts_at?: string;
          status?: 'cancelled' | 'draft' | 'published';
          title?: string;
        };
        Relationships: [];
      };
      push_notification_jobs: {
        Row: {
          ask_psi_conversation_id: string | null;
          attempt_count: number;
          available_at: string;
          booking_request_id: string | null;
          completed_at: string | null;
          created_at: string;
          event_id: string;
          id: string;
          last_attempt_at: string | null;
          last_error_code: string | null;
          provider_ticket_id: string | null;
          recipient_user_id: string;
          status: 'cancelled' | 'failed' | 'pending' | 'processing' | 'succeeded';
          updated_at: string;
        };
        Insert: Record<never, never>;
        Update: Record<never, never>;
        Relationships: [];
      };
      odometer_readings: {
        Row: {
          created_at: string;
          created_by: string;
          customer_id: string;
          id: string;
          reading_km: number;
          recorded_at: string;
          record_source: 'customer_entry' | 'psi_record';
          service_completion_id: string | null;
          vehicle_id: string;
        };
        Insert: {
          created_at?: string;
          created_by: string;
          customer_id: string;
          id?: string;
          reading_km: number;
          recorded_at?: string;
          record_source: 'customer_entry' | 'psi_record';
          service_completion_id?: string | null;
          vehicle_id: string;
        };
        Update: Record<never, never>;
        Relationships: [];
      };
      recommended_work: {
        Row: {
          archived_at: string | null;
          created_at: string;
          created_by: string;
          customer_id: string;
          id: string;
          notes: string | null;
          record_source: 'customer_entry' | 'psi_record';
          status: 'due_soon' | 'monitor' | 'priority' | 'recommended';
          timing: string | null;
          title: string;
          updated_at: string;
          vehicle_id: string;
        };
        Insert: {
          archived_at?: string | null;
          created_at?: string;
          created_by: string;
          customer_id: string;
          id?: string;
          notes?: string | null;
          record_source: 'customer_entry' | 'psi_record';
          status: 'due_soon' | 'monitor' | 'priority' | 'recommended';
          timing?: string | null;
          title: string;
          updated_at?: string;
          vehicle_id: string;
        };
        Update: {
          archived_at?: string | null;
          notes?: string | null;
          status?: 'due_soon' | 'monitor' | 'priority' | 'recommended';
          timing?: string | null;
          title?: string;
          updated_at?: string;
        };
        Relationships: [];
      };
      repair_records: {
        Row: {
          archived_at: string | null;
          created_at: string;
          created_by: string;
          customer_id: string;
          id: string;
          notes: string | null;
          odometer_km: number | null;
          record_kind: 'inspection' | 'repair' | 'service';
          record_source: 'customer_entry' | 'psi_record';
          repair_date: string;
          service_completion_id: string | null;
          title: string;
          updated_at: string;
          vehicle_id: string;
        };
        Insert: {
          archived_at?: string | null;
          created_at?: string;
          created_by: string;
          customer_id: string;
          id?: string;
          notes?: string | null;
          odometer_km?: number | null;
          record_kind?: 'inspection' | 'repair' | 'service';
          record_source: 'customer_entry' | 'psi_record';
          repair_date: string;
          service_completion_id?: string | null;
          title: string;
          updated_at?: string;
          vehicle_id: string;
        };
        Update: {
          archived_at?: string | null;
          notes?: string | null;
          odometer_km?: number | null;
          record_kind?: 'inspection' | 'repair' | 'service';
          repair_date?: string;
          title?: string;
          updated_at?: string;
        };
        Relationships: [];
      };
      service_completions: {
        Row: {
          booking_request_id: string;
          completed_at: string;
          created_at: string;
          created_by: string;
          customer_id: string;
          id: string;
          next_check_in_date: string | null;
          next_check_in_odometer_km: number | null;
          odometer_km: number | null;
          summary: string;
          vehicle_id: string;
        };
        Insert: {
          booking_request_id: string;
          completed_at?: string;
          created_at?: string;
          created_by: string;
          customer_id: string;
          id?: string;
          next_check_in_date?: string | null;
          next_check_in_odometer_km?: number | null;
          odometer_km?: number | null;
          summary: string;
          vehicle_id: string;
        };
        Update: Record<never, never>;
        Relationships: [];
      };
      staff_members: {
        Row: {
          activated_at: string | null;
          created_at: string;
          email: string;
          id: string;
          invited_at: string;
          role: 'owner' | 'staff';
          status: 'active' | 'disabled' | 'pending';
          updated_at: string;
          user_id: string | null;
        };
        Insert: {
          activated_at?: string | null;
          created_at?: string;
          email: string;
          id?: string;
          invited_at?: string;
          role: 'owner' | 'staff';
          status?: 'active' | 'disabled' | 'pending';
          updated_at?: string;
          user_id?: string | null;
        };
        Update: {
          activated_at?: string | null;
          email?: string;
          role?: 'owner' | 'staff';
          status?: 'active' | 'disabled' | 'pending';
          updated_at?: string;
          user_id?: string | null;
        };
        Relationships: [];
      };
      vehicle_files: {
        Row: {
          archived_at: string | null;
          bucket_id: 'vehicle-documents' | 'vehicle-photos';
          created_at: string;
          created_by: string;
          customer_id: string;
          dyno_record_id: string | null;
          file_kind: 'dyno_graph' | 'invoice' | 'repair_document' | 'vehicle_photo';
          file_size_bytes: number;
          id: string;
          invoice_id: string | null;
          mime_type: string;
          object_path: string;
          record_source: 'customer_entry' | 'psi_record';
          updated_at: string;
          vehicle_id: string;
        };
        Insert: {
          archived_at?: string | null;
          bucket_id: 'vehicle-documents' | 'vehicle-photos';
          created_at?: string;
          created_by: string;
          customer_id: string;
          dyno_record_id?: string | null;
          file_kind: 'dyno_graph' | 'invoice' | 'repair_document' | 'vehicle_photo';
          file_size_bytes: number;
          id?: string;
          invoice_id?: string | null;
          mime_type: string;
          object_path: string;
          record_source: 'customer_entry' | 'psi_record';
          updated_at?: string;
          vehicle_id: string;
        };
        Update: {
          archived_at?: string | null;
          bucket_id?: 'vehicle-documents' | 'vehicle-photos';
          dyno_record_id?: string | null;
          file_kind?: 'dyno_graph' | 'invoice' | 'repair_document' | 'vehicle_photo';
          file_size_bytes?: number;
          invoice_id?: string | null;
          mime_type?: string;
          object_path?: string;
          updated_at?: string;
        };
        Relationships: [];
      };
    };
    Views: {
      vehicle_service_summary: {
        Row: {
          customer_id: string | null;
          latest_customer_odometer_km: number | null;
          latest_customer_odometer_recorded_at: string | null;
          latest_psi_odometer_km: number | null;
          latest_psi_odometer_recorded_on: string | null;
          latest_psi_service_at: string | null;
          next_psi_check_in_date: string | null;
          next_psi_check_in_odometer_km: number | null;
          vehicle_id: string | null;
        };
        Relationships: [];
      };
    };
    Functions: {
      staff_bank_deposit_sync_status: {
        Args: { p_booking_id: string };
        Returns: unknown;
      };
      manage_car_listing_media: {
        Args: { p_action: string; p_listing_id: string; p_media_id?: string; p_metadata?: Record<string, unknown> };
        Returns: Record<string, unknown>;
      };
      review_historical_import_request: {
        Args: {
          p_imported_item_count?: number;
          p_request_id: string;
          p_staff_note?: string | null;
          p_status: string;
        };
        Returns: Database['public']['Tables']['historical_import_requests']['Row'];
      };
      mark_ask_psi_conversation_read: {
        Args: { p_conversation_id: string; p_read_through_message_id?: string | null };
        Returns: string;
      };
      open_ask_psi_conversation: {
        Args: {
          p_body: string;
          p_booking_request_id: string | null;
          p_client_nonce: string;
          p_topic: string;
          p_vehicle_id: string | null;
        };
        Returns: { conversation_id: string; message_id: string }[];
      };
      send_ask_psi_message: {
        Args: {
          p_body: string | null;
          p_client_nonce: string;
          p_conversation_id: string;
          p_message_kind?: string;
        };
        Returns: Database['public']['Tables']['ask_psi_messages']['Row'];
      };
      send_ask_psi_photo: {
        Args: {
          p_caption: string | null;
          p_client_nonce: string;
          p_conversation_id: string;
          p_file_size_bytes: number;
          p_height?: number | null;
          p_message_id: string;
          p_mime_type: string;
          p_object_path: string;
          p_width?: number | null;
        };
        Returns: Database['public']['Tables']['ask_psi_messages']['Row'];
      };
      set_ask_psi_conversation_status: {
        Args: {
          p_assign_to_self?: boolean;
          p_conversation_id: string;
          p_status: string;
        };
        Returns: Database['public']['Tables']['ask_psi_conversations']['Row'];
      };
      customer_archive_vehicle: {
        Args: { p_vehicle_id: string };
        Returns: void;
      };
      customer_set_primary_vehicle: {
        Args: { p_vehicle_id: string };
        Returns: void;
      };
      claim_workshop_contact: {
        Args: { p_customer_id: string; p_workshop_contact_id: string };
        Returns: Record<string, unknown>;
      };
    };
    Enums: Record<never, never>;
    CompositeTypes: Record<never, never>;
  };
};

export type AccountDeletionRequestRow = Database['public']['Tables']['account_deletion_requests']['Row'];
export type AskPsiAttachmentRow = Database['public']['Tables']['ask_psi_attachments']['Row'];
export type AskPsiConversationRow = Database['public']['Tables']['ask_psi_conversations']['Row'];
export type AskPsiEmailJobRow = Database['public']['Tables']['ask_psi_email_jobs']['Row'];
export type AskPsiMessageRow = Database['public']['Tables']['ask_psi_messages']['Row'];
export type CustomerInvitationRow = Database['public']['Tables']['customer_invitations']['Row'];
export type CustomerProfileRow = Database['public']['Tables']['customer_profiles']['Row'];
export type AuditEventRow = Database['public']['Tables']['audit_events']['Row'];
export type BookingIntegrationJobRow = Database['public']['Tables']['booking_integration_jobs']['Row'];
export type BookingPaymentAttemptRow = Database['public']['Tables']['booking_payment_attempts']['Row'];
export type BookingPaymentEventRow = Database['public']['Tables']['booking_payment_events']['Row'];
export type CustomerVehicleRow = Database['public']['Tables']['customer_vehicles']['Row'];
export type HistoricalImportRequestRow = Database['public']['Tables']['historical_import_requests']['Row'];
export type WorkshopContactRow = Database['public']['Tables']['workshop_contacts']['Row'];
export type WorkshopVehicleRow = Database['public']['Tables']['workshop_vehicles']['Row'];
export type BookingRequestRow = Database['public']['Tables']['booking_requests']['Row'];
export type CarSaleEmailJobRow = Database['public']['Tables']['car_sale_email_jobs']['Row'];
export type CustomerCarListingRow = Database['public']['Tables']['customer_car_listings']['Row'];
export type DynoRecordRow = Database['public']['Tables']['dyno_records']['Row'];
export type InvoiceRow = Database['public']['Tables']['invoices']['Row'];
export type NotificationEventRow = Omit<Database['public']['Tables']['notification_events']['Row'], 'ask_psi_conversation_id' | 'car_sale_listing_id'> & {
  ask_psi_conversation_id?: string | null;
  car_sale_listing_id?: string | null;
};
export type NotificationPreferenceRow = Database['public']['Tables']['notification_preferences']['Row'];
export type OdometerReadingRow = Database['public']['Tables']['odometer_readings']['Row'];
export type PsiEventRow = Database['public']['Tables']['psi_events']['Row'];
export type RecommendedWorkRow = Database['public']['Tables']['recommended_work']['Row'];
export type RepairRecordRow = Database['public']['Tables']['repair_records']['Row'];
export type ServiceCompletionRow = Database['public']['Tables']['service_completions']['Row'];
export type StaffMemberRow = Database['public']['Tables']['staff_members']['Row'];
export type VehicleFileRow = Database['public']['Tables']['vehicle_files']['Row'];
export type VehicleServiceSummaryRow = Database['public']['Views']['vehicle_service_summary']['Row'];
