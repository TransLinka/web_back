-- Translinka Database Schema
-- This file initializes the database with all required tables

-- Enable UUID extension
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

-- Users table for authentication
CREATE TABLE IF NOT EXISTS users (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    email VARCHAR(255) UNIQUE NOT NULL,
    password_hash VARCHAR(255) NOT NULL,
    first_name VARCHAR(100) NOT NULL,
    last_name VARCHAR(100) NOT NULL,
    phone VARCHAR(20),
    preferred_language VARCHAR(5) DEFAULT 'en',
    is_active BOOLEAN DEFAULT true,
    is_verified BOOLEAN DEFAULT false,
    last_login_at TIMESTAMP WITH TIME ZONE,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

-- User preferences
CREATE TABLE IF NOT EXISTS user_preferences (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    notification_enabled BOOLEAN DEFAULT true,
    theme VARCHAR(20) DEFAULT 'light',
    language VARCHAR(5) DEFAULT 'en',
    location JSONB,
    frequent_routes JSONB DEFAULT '[]',
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

-- Chat sessions
CREATE TABLE IF NOT EXISTS chat_sessions (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title VARCHAR(255),
    is_active BOOLEAN DEFAULT true,
    metadata JSONB DEFAULT '{}',
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

-- Chat messages
CREATE TABLE IF NOT EXISTS chat_messages (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    session_id UUID NOT NULL REFERENCES chat_sessions(id) ON DELETE CASCADE,
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    message_type VARCHAR(20) NOT NULL CHECK (message_type IN ('user', 'bot', 'system')),
    content TEXT NOT NULL,
    intent VARCHAR(100),
    entities JSONB DEFAULT '{}',
    confidence FLOAT,
    response_time_ms INTEGER,
    metadata JSONB DEFAULT '{}',
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

-- Transport routes cache
CREATE TABLE IF NOT EXISTS transport_routes (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    route_code VARCHAR(50) NOT NULL,
    name VARCHAR(255) NOT NULL,
    description TEXT,
    origin VARCHAR(255) NOT NULL,
    destination VARCHAR(255) NOT NULL,
    stops JSONB DEFAULT '[]',
    schedule JSONB DEFAULT '{}',
    fare DECIMAL(10,2),
    distance_km FLOAT,
    duration_minutes INTEGER,
    transport_type VARCHAR(50) DEFAULT 'bus',
    operator VARCHAR(255),
    is_active BOOLEAN DEFAULT true,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(route_code)
);

-- Transport schedules
CREATE TABLE IF NOT EXISTS transport_schedules (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    route_id UUID NOT NULL REFERENCES transport_routes(id) ON DELETE CASCADE,
    departure_time TIME NOT NULL,
    arrival_time TIME NOT NULL,
    days_of_week INTEGER[] DEFAULT '{1,2,3,4,5,6,7}', -- 1=Monday, 7=Sunday
    frequency_minutes INTEGER DEFAULT 30,
    is_active BOOLEAN DEFAULT true,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

-- Traffic and jam information
CREATE TABLE IF NOT EXISTS traffic_info (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    location VARCHAR(255) NOT NULL,
    coordinates POINT,
    traffic_level VARCHAR(20) CHECK (traffic_level IN ('light', 'moderate', 'heavy', 'blocked')),
    description TEXT,
    estimated_delay_minutes INTEGER DEFAULT 0,
    reported_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    expires_at TIMESTAMP WITH TIME ZONE,
    source VARCHAR(100) DEFAULT 'system'
);

-- Entertainment content cache
CREATE TABLE IF NOT EXISTS entertainment_content (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    content_type VARCHAR(50) NOT NULL CHECK (content_type IN ('joke', 'fact', 'quiz', 'news', 'motivation')),
    title VARCHAR(255),
    content TEXT NOT NULL,
    language VARCHAR(5) DEFAULT 'en',
    category VARCHAR(100),
    difficulty VARCHAR(20), -- for quizzes
    source VARCHAR(255),
    metadata JSONB DEFAULT '{}',
    is_active BOOLEAN DEFAULT true,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

-- FAQ and support content
CREATE TABLE IF NOT EXISTS faq_content (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    question TEXT NOT NULL,
    answer TEXT NOT NULL,
    category VARCHAR(100) NOT NULL,
    language VARCHAR(5) DEFAULT 'en',
    keywords TEXT[],
    priority INTEGER DEFAULT 1,
    is_active BOOLEAN DEFAULT true,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

-- User feedback and ratings
CREATE TABLE IF NOT EXISTS user_feedback (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    session_id UUID REFERENCES chat_sessions(id) ON DELETE SET NULL,
    message_id UUID REFERENCES chat_messages(id) ON DELETE SET NULL,
    feedback_type VARCHAR(20) CHECK (feedback_type IN ('rating', 'comment', 'bug_report', 'suggestion')),
    rating INTEGER CHECK (rating BETWEEN 1 AND 5),
    comment TEXT,
    metadata JSONB DEFAULT '{}',
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

-- API usage tracking
CREATE TABLE IF NOT EXISTS api_usage (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    user_id UUID REFERENCES users(id) ON DELETE SET NULL,
    endpoint VARCHAR(255) NOT NULL,
    method VARCHAR(10) NOT NULL,
    status_code INTEGER NOT NULL,
    response_time_ms INTEGER,
    request_size_bytes INTEGER,
    response_size_bytes INTEGER,
    user_agent TEXT,
    ip_address INET,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

-- System notifications
CREATE TABLE IF NOT EXISTS notifications (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    user_id UUID REFERENCES users(id) ON DELETE CASCADE,
    type VARCHAR(50) NOT NULL,
    title VARCHAR(255) NOT NULL,
    message TEXT NOT NULL,
    data JSONB DEFAULT '{}',
    is_read BOOLEAN DEFAULT false,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    read_at TIMESTAMP WITH TIME ZONE
);

-- Create indexes for better performance
CREATE INDEX IF NOT EXISTS idx_users_email ON users(email);
CREATE INDEX IF NOT EXISTS idx_users_active ON users(is_active);
CREATE INDEX IF NOT EXISTS idx_chat_sessions_user_id ON chat_sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_chat_messages_session_id ON chat_messages(session_id);
CREATE INDEX IF NOT EXISTS idx_chat_messages_created_at ON chat_messages(created_at);
CREATE INDEX IF NOT EXISTS idx_transport_routes_active ON transport_routes(is_active);
CREATE INDEX IF NOT EXISTS idx_transport_routes_origin_dest ON transport_routes(origin, destination);
CREATE INDEX IF NOT EXISTS idx_traffic_info_location ON traffic_info(location);
CREATE INDEX IF NOT EXISTS idx_traffic_info_coordinates ON traffic_info USING GIST(coordinates);
CREATE INDEX IF NOT EXISTS idx_entertainment_content_type ON entertainment_content(content_type, language);
CREATE INDEX IF NOT EXISTS idx_faq_content_category ON faq_content(category, language);
CREATE INDEX IF NOT EXISTS idx_api_usage_created_at ON api_usage(created_at);
CREATE INDEX IF NOT EXISTS idx_notifications_user_unread ON notifications(user_id, is_read);

-- Create updated_at trigger function
CREATE OR REPLACE FUNCTION update_updated_at_column()
RETURNS TRIGGER AS $$
BEGIN
    NEW.updated_at = CURRENT_TIMESTAMP;
    RETURN NEW;
END;
$$ language 'plpgsql';

-- Apply updated_at triggers
CREATE TRIGGER update_users_updated_at BEFORE UPDATE ON users FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();
CREATE TRIGGER update_user_preferences_updated_at BEFORE UPDATE ON user_preferences FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();
CREATE TRIGGER update_chat_sessions_updated_at BEFORE UPDATE ON chat_sessions FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();
CREATE TRIGGER update_transport_routes_updated_at BEFORE UPDATE ON transport_routes FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();
CREATE TRIGGER update_faq_content_updated_at BEFORE UPDATE ON faq_content FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

-- Insert sample data
INSERT INTO transport_routes (route_code, name, origin, destination, fare, distance_km, duration_minutes) VALUES
('KGL-HUY-001', 'Kigali - Huye Express', 'Kigali', 'Huye', 2500.00, 135, 180),
('KGL-MSZ-001', 'Kigali - Musanze Direct', 'Kigali', 'Musanze', 2000.00, 95, 120),
('KGL-RBV-001', 'Kigali - Rubavu Route', 'Kigali', 'Rubavu', 3000.00, 155, 210),
('KGL-NYG-001', 'Kigali - Nyagatare Express', 'Kigali', 'Nyagatare', 2200.00, 110, 150)
ON CONFLICT (route_code) DO NOTHING;

INSERT INTO faq_content (question, answer, category, language) VALUES
('How do I find bus schedules?', 'You can ask me about bus schedules by saying "What time does the bus to Huye leave?" or "Show me buses from Kigali to Musanze".', 'transport', 'en'),
('What payment methods are accepted?', 'Most buses accept cash payments in Rwandan Francs. Some modern buses also accept mobile money (MTN Mobile Money, Airtel Money).', 'transport', 'en'),
('How can I get traffic updates?', 'Ask me about traffic conditions by saying "Is there traffic on the way to Huye?" or "What''s the traffic like in Kigali?"', 'transport', 'en'),
('Can you tell me jokes?', 'Yes! Just ask me to tell you a joke and I''ll share something funny to brighten your day.', 'entertainment', 'en'),
('What languages do you support?', 'I support English, Kinyarwanda, and French. You can switch languages anytime by asking me.', 'general', 'en')
ON CONFLICT DO NOTHING;

INSERT INTO entertainment_content (content_type, title, content, language, category) VALUES
('joke', 'Transport Joke', 'Why don''t buses ever get lost? Because they always follow their route!', 'en', 'transport'),
('fact', 'Rwanda Transport Fact', 'Did you know that Rwanda has one of the most efficient public transport systems in East Africa?', 'en', 'transport'),
('motivation', 'Daily Motivation', 'Every journey begins with a single step. Make today count!', 'en', 'general'),
('news', 'Transport Update', 'New electric buses are being introduced in Kigali to promote sustainable transportation.', 'en', 'transport')
ON CONFLICT DO NOTHING;